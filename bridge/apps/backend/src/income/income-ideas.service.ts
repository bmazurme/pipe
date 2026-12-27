import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import { NotifyService } from '../telegram/notify.service';
import { type IdeaStatus, IncomeIdea } from './entities/income-idea.entity';
import { IncomeSettings } from './entities/income-settings.entity';
import {
  type IdeaDraft,
  developPrompt,
  ideasPrompt,
  parseIdeas,
} from './ideas';
import { type AskOutcome, IncomeLlmService } from './income-llm.service';
import { IncomeProfileService } from './income-profile.service';
import { IncomeService } from './income.service';
import { localTime } from './local-time';

const TICK_MS = 10 * 60_000;
// The weekly run starts at the digest hour and not after this one: a bridge that was down all day does not send Monday's ideas at midnight.
const LATEST_HOUR = 21;
const TASTE_TITLES = 10;
const KNOWN_TITLES = 40;
// A model writing 4 ideas needs more than a one-line answer.
const ASK_TIMEOUT_MS = 240_000;

export interface RunState {
  running: boolean;
  lastAt: Date | null;
  lastStatus: string | null;
}

// Startup ideas by the owner's profile (INCOME-PLAN.md §11, stage 3): a weekly run on the settings' weekday, the owner's «Придумать сейчас», and
// «Развить» on one idea. Every question goes through IncomeLlmService (dictionary, budget, pool of models). The owner's 👍/👎 (with a word why) and his
// rules go into the next question, so the ideas follow his taste; nothing is remembered outside the tables.
@Injectable()
export class IncomeIdeasService {
  private readonly logger = new Logger(IncomeIdeasService.name);
  private running = false;

  constructor(
    @InjectRepository(IncomeIdea)
    private readonly ideas: Repository<IncomeIdea>,
    @InjectRepository(IncomeSettings)
    private readonly settingsRepo: Repository<IncomeSettings>,
    private readonly income: IncomeService,
    private readonly profiles: IncomeProfileService,
    private readonly llm: IncomeLlmService,
    @Optional() private readonly notifier?: NotifyService,
  ) {}

  list(): Promise<IncomeIdea[]> {
    return this.ideas.find({ order: { id: 'DESC' }, take: 200 });
  }

  async state(): Promise<RunState> {
    const settings = await this.income.settings();

    return {
      running: this.running,
      lastAt: settings.lastIdeasAt,
      lastStatus: settings.lastIdeasStatus,
    };
  }

  async feedback(
    id: number,
    status: IdeaStatus,
    note?: string | null,
  ): Promise<IncomeIdea> {
    const idea = await this.ideas.findOneBy({ id });

    if (!idea) throw new NotFoundException('Нет такой идеи');

    return this.ideas.save({
      ...idea,
      status,
      ...(note !== undefined ? { feedbackNote: note?.trim() || null } : {}),
    });
  }

  // The owner's button: runs in the background (a model may take minutes); the page polls `state()`.
  startManual(): void {
    if (this.running)
      throw new ConflictException('Идеи уже придумываются — подождите');

    void this.generate('manual');
  }

  async develop(id: number, note: string | null): Promise<void> {
    const idea = await this.ideas.findOneBy({ id });

    if (!idea) throw new NotFoundException('Нет такой идеи');
    if (this.running)
      throw new ConflictException('Модель уже занята идеями — подождите');

    void this.run('develop', async () => {
      const settings = await this.income.settings();
      const outcome = await this.llm.ask(
        `Доход: развить идею «${idea.title}»`,
        developPrompt({
          profile: await this.profiles.profileText(),
          notes: await this.noteTexts(),
          idea,
          note: note?.trim() || null,
          hoursPerWeek: settings.hoursPerWeek,
        }),
        (answer) => parseIdeas(answer, 1),
        ASK_TIMEOUT_MS,
      );

      if (!outcome.ok) return outcome;

      await this.ideas.save(
        this.ideas.create({
          ...outcome.value[0],
          status: 'new',
          parentId: idea.id,
          iteration: idea.iteration + 1,
          model: outcome.model,
          trigger: 'develop',
        }),
      );

      if (note?.trim())
        await this.ideas.save({ ...idea, feedbackNote: note.trim() });

      return outcome;
    });
  }

  async generate(
    trigger: 'schedule' | 'manual',
  ): Promise<AskOutcome<IdeaDraft[]>> {
    return this.run(trigger, async () => {
      const settings = await this.income.settings();
      const recent = await this.ideas.find({
        order: { id: 'DESC' },
        take: 200,
      });
      const liked = recent
        .filter((idea) => idea.status === 'liked')
        .slice(0, TASTE_TITLES);
      const disliked = recent
        .filter((idea) => idea.status === 'disliked')
        .slice(0, TASTE_TITLES);
      const count = settings.ideasPerRun;
      const outcome = await this.llm.ask(
        'Доход: идеи стартапов',
        ideasPrompt({
          profile: await this.profiles.profileText(),
          notes: await this.noteTexts(),
          liked: liked.map((idea) => idea.title),
          disliked: disliked.map((idea) => ({
            title: idea.title,
            note: idea.feedbackNote,
          })),
          known: recent.slice(0, KNOWN_TITLES).map((idea) => idea.title),
          count,
          hoursPerWeek: settings.hoursPerWeek,
        }),
        (answer) => parseIdeas(answer, count),
        ASK_TIMEOUT_MS,
      );

      if (!outcome.ok) return outcome;

      await this.ideas.save(
        outcome.value.map((draft) =>
          this.ideas.create({
            ...draft,
            status: 'new',
            iteration: 1,
            model: outcome.model,
            trigger,
          }),
        ),
      );

      return outcome;
    });
  }

  // The weekly run: on the settings' weekday, from the digest hour on, once a day. The date is marked BEFORE the run, so a slow model or a restart in
  // the middle does not run it twice; a failure is told once with what to do.
  @Interval(TICK_MS)
  @LeaderOnly()
  async tick(now = new Date()): Promise<void> {
    try {
      const settings = await this.income.settings();
      const local = localTime(now, settings.timezone);

      if (!settings.enabled || this.running) return;
      if (
        local.weekday !== settings.ideasWeekday ||
        local.hour < settings.digestHour ||
        local.hour >= LATEST_HOUR
      )
        return;
      if (settings.lastIdeasDate === local.date) return;

      await this.settingsRepo.update(
        { id: settings.id },
        { lastIdeasDate: local.date },
      );

      const outcome = await this.generate('schedule');

      await this.tell(outcome);
    } catch (error) {
      this.logger.warn(
        `Income weekly ideas failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async tell(outcome: AskOutcome<IdeaDraft[]>): Promise<void> {
    if (!this.notifier) return;

    if (outcome.ok) {
      await this.notifier.send(
        [
          `💡 Доход: ${outcome.value.length} новых идей (${outcome.model})`,
          ...outcome.value.map((idea) => `• ${idea.title}`),
          '',
          'ЧТО СДЕЛАТЬ: откройте bridge → Доход → Идеи и отметьте 👍/👎 (с причиной) — следующие идеи учтут ваш выбор; «Развить» уточнит понравившуюся.',
        ].join('\n'),
      );

      return;
    }

    const what: Record<typeof outcome.reason, string> = {
      budget:
        'поднимите «Запросов к моделям в неделю» (Доход → Настройки) или подождите понедельника, затем «Придумать сейчас» на вкладке Идеи.',
      anonymize:
        'добавьте в словарь (Доход → Словарь) написание, которое осталось в профиле или правилах; проверьте вкладку Профиль → «Что увидит модель»; затем «Придумать сейчас».',
      models:
        'проверьте, что хотя бы один воркер онлайн и берёт чат (Worker → Worker’ы), и что в пуле моделей (Доход → Настройки) их несколько; затем «Придумать сейчас».',
      owner:
        'войдите в bridge под владельцем (переменная EMAILS) и нажмите «Придумать сейчас».',
    };

    await this.notifier.send(
      [
        `⚠️ Доход: недельные идеи не получены — ${outcome.status}`,
        '',
        `ЧТО СДЕЛАТЬ: ${what[outcome.reason]}`,
      ].join('\n'),
    );
  }

  private async run<T>(
    trigger: string,
    work: () => Promise<AskOutcome<T>>,
  ): Promise<AskOutcome<T>> {
    if (this.running)
      throw new ConflictException('Идеи уже придумываются — подождите');

    this.running = true;

    try {
      const outcome = await work();
      const settings = await this.income.settings();

      await this.settingsRepo.update(
        { id: settings.id },
        {
          lastIdeasAt: new Date(),
          lastIdeasStatus: `${trigger === 'develop' ? 'развитие' : trigger === 'schedule' ? 'по расписанию' : 'по кнопке'}: ${outcome.status}`,
        },
      );

      return outcome;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.warn(`Income ideas (${trigger}) failed: ${message}`);
      await this.settingsRepo.update(
        { id: (await this.income.settings()).id },
        { lastIdeasAt: new Date(), lastIdeasStatus: `ошибка: ${message}` },
      );

      return { ok: false, reason: 'models', status: message };
    } finally {
      this.running = false;
    }
  }

  private async noteTexts(): Promise<string[]> {
    return (await this.income.notes()).map((note) => note.text);
  }
}
