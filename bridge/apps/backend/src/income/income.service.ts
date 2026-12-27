import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { IncomeDictionaryEntry } from './entities/income-dictionary-entry.entity';
import { IncomeNote } from './entities/income-note.entity';
import { IncomeSettings } from './entities/income-settings.entity';
import {
  type AnonymizePreview,
  type Anonymizer,
  compileAnonymizer,
} from './income-anonymize';
import {
  DEFAULT_DIGEST_HOUR,
  DEFAULT_DIGEST_SIZE,
  DEFAULT_GITHUB_LOGINS,
  DEFAULT_HOURS_PER_WEEK,
  DEFAULT_IDEAS_PER_RUN,
  DEFAULT_IDEAS_WEEKDAY,
  DEFAULT_MODELS,
  DEFAULT_TIMEZONE,
  DEFAULT_WEEKLY_LLM_LIMIT,
  INCOME_SETTINGS_ID,
  MAX_DICTIONARY_ENTRIES,
  MAX_NOTES,
  PLACEHOLDER_PATTERN,
} from './income-defaults';

export type SettingsPatch = Partial<Omit<IncomeSettings, 'id' | 'updatedAt'>>;

export interface DictionaryInput {
  term?: string;
  placeholder?: string;
  enabled?: boolean;
}

// The Income module's settings, its own dictionary and the owner's notes (stage 1). The anonymizer built from the dictionary is cached and rebuilt
// after every change of the dictionary, so a later stage asks `anonymizer()` before each question to a model without reading the table each time.
@Injectable()
export class IncomeService {
  private cached: Anonymizer | null = null;

  constructor(
    @InjectRepository(IncomeSettings)
    private readonly settingsRepo: Repository<IncomeSettings>,
    @InjectRepository(IncomeDictionaryEntry)
    private readonly dictionaryRepo: Repository<IncomeDictionaryEntry>,
    @InjectRepository(IncomeNote)
    private readonly notesRepo: Repository<IncomeNote>,
  ) {}

  async settings(): Promise<IncomeSettings> {
    const known = await this.settingsRepo.findOne({
      where: { id: INCOME_SETTINGS_ID },
    });

    if (known) return known;

    return this.settingsRepo.save(
      this.settingsRepo.create({
        id: INCOME_SETTINGS_ID,
        enabled: true,
        hoursPerWeek: DEFAULT_HOURS_PER_WEEK,
        minHourlyRate: null,
        minProjectBudget: null,
        remote: 'preferred',
        models: [...DEFAULT_MODELS],
        weeklyLlmLimit: DEFAULT_WEEKLY_LLM_LIMIT,
        digestHour: DEFAULT_DIGEST_HOUR,
        digestSize: DEFAULT_DIGEST_SIZE,
        ideasWeekday: DEFAULT_IDEAS_WEEKDAY,
        timezone: DEFAULT_TIMEZONE,
        profileText: '',
        ideasPerRun: DEFAULT_IDEAS_PER_RUN,
        lastIdeasDate: null,
        lastIdeasAt: null,
        lastIdeasStatus: null,
        lastMarketDate: null,
        githubLogins: [...DEFAULT_GITHUB_LOGINS],
      }),
    );
  }

  async updateSettings(patch: SettingsPatch): Promise<IncomeSettings> {
    const settings = await this.settings();
    const changes = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );

    return this.settingsRepo.save({ ...settings, ...changes });
  }

  dictionary(): Promise<IncomeDictionaryEntry[]> {
    return this.dictionaryRepo.find({ order: { id: 'ASC' } });
  }

  async addTerm(input: DictionaryInput): Promise<IncomeDictionaryEntry> {
    const term = (input.term ?? '').trim();
    const all = await this.dictionary();

    if (all.length >= MAX_DICTIONARY_ENTRIES) {
      throw new BadRequestException(
        `В словаре уже ${MAX_DICTIONARY_ENTRIES} строк — удалите ненужные`,
      );
    }

    const placeholder = input.placeholder?.trim() || this.nextPlaceholder(all);

    this.assertUnique(all, term, placeholder);

    const saved = await this.dictionaryRepo.save(
      this.dictionaryRepo.create({
        term,
        placeholder,
        enabled: input.enabled ?? true,
      }),
    );

    this.cached = null;

    return saved;
  }

  async updateTerm(
    id: number,
    input: DictionaryInput,
  ): Promise<IncomeDictionaryEntry> {
    const all = await this.dictionary();
    const entry = all.find((row) => row.id === id);

    if (!entry) throw new NotFoundException('Нет такой строки словаря');

    const term = input.term !== undefined ? input.term.trim() : entry.term;
    const placeholder =
      input.placeholder !== undefined
        ? input.placeholder.trim()
        : entry.placeholder;

    this.assertUnique(
      all.filter((row) => row.id !== id),
      term,
      placeholder,
    );

    const saved = await this.dictionaryRepo.save({
      ...entry,
      term,
      placeholder,
      enabled: input.enabled ?? entry.enabled,
    });

    this.cached = null;

    return saved;
  }

  async removeTerm(id: number): Promise<void> {
    const result = await this.dictionaryRepo.delete(id);

    if (!result.affected)
      throw new NotFoundException('Нет такой строки словаря');

    this.cached = null;
  }

  // What every later stage calls before a question to a model: the enabled lines of the dictionary, compiled once until the dictionary changes.
  async anonymizer(): Promise<Anonymizer> {
    if (this.cached) return this.cached;

    const rows = await this.dictionaryRepo.find({ where: { enabled: true } });

    this.cached = compileAnonymizer(rows);

    return this.cached;
  }

  // The page's «Проверить»: what a model would see of this text, and whether it would be refused.
  async check(text: string): Promise<AnonymizePreview> {
    return (await this.anonymizer()).preview(text);
  }

  notes(): Promise<IncomeNote[]> {
    return this.notesRepo.find({ order: { id: 'DESC' } });
  }

  async addNote(
    text: string,
    source: IncomeNote['source'] = 'page',
  ): Promise<IncomeNote> {
    const trimmed = text.trim();

    if (!trimmed) throw new BadRequestException('Пустая заметка');

    if ((await this.notesRepo.count()) >= MAX_NOTES) {
      throw new BadRequestException(
        `Заметок уже ${MAX_NOTES} — удалите устаревшие`,
      );
    }

    return this.notesRepo.save(
      this.notesRepo.create({ text: trimmed, source }),
    );
  }

  async removeNote(id: number): Promise<void> {
    const result = await this.notesRepo.delete(id);

    if (!result.affected) throw new NotFoundException('Нет такой заметки');
  }

  private assertUnique(
    others: IncomeDictionaryEntry[],
    term: string,
    placeholder: string,
  ): void {
    if (!term) throw new BadRequestException('Пустое слово');

    if (!PLACEHOLDER_PATTERN.test(placeholder)) {
      throw new BadRequestException(
        'Замена — одно слово из букв, цифр, «_» или «-», от 2 до 64 знаков',
      );
    }

    const lower = (value: string) => value.toLocaleLowerCase('ru-RU');

    if (others.some((row) => lower(row.term) === lower(term))) {
      throw new ConflictException('Это слово уже есть в словаре');
    }

    if (others.some((row) => lower(row.placeholder) === lower(placeholder))) {
      throw new ConflictException('Эта замена уже занята');
    }

    // A placeholder that is itself a dictionary word would be replaced again on the way out — and could not be told apart on the way back.
    if (
      others.some((row) => lower(row.term) === lower(placeholder)) ||
      others.some((row) => lower(row.placeholder) === lower(term)) ||
      lower(term) === lower(placeholder)
    ) {
      throw new BadRequestException(
        'Слово и замена не должны совпадать ни с одним словом или заменой словаря',
      );
    }
  }

  private nextPlaceholder(all: IncomeDictionaryEntry[]): string {
    const taken = new Set(
      all.map((row) => row.placeholder.toLocaleLowerCase('ru-RU')),
    );
    let n = all.length + 1;

    while (taken.has(`anon_${n}`)) n += 1;

    return `ANON_${n}`;
  }
}
