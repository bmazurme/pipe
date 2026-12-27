import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import type { IncomeDictionaryEntry } from './entities/income-dictionary-entry.entity';
import { IncomeService } from './income.service';
import { NotAnonymizedError } from './income-anonymize';

function repo<T extends { id: number }>(rows: T[] = []) {
  let nextId = rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;

  return {
    rows,
    find: jest.fn(async (options?: { where?: Partial<T> }) =>
      rows.filter((row) =>
        Object.entries(options?.where ?? {}).every(
          ([key, value]) => (row as Record<string, unknown>)[key] === value,
        ),
      ),
    ),
    findOne: jest.fn(
      async ({ where }: { where: Partial<T> }) =>
        rows.find((row) => row.id === where.id) ?? null,
    ),
    count: jest.fn(async () => rows.length),
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as T),
    save: jest.fn(async (row: T) => {
      const withId = { ...row, id: row.id ?? nextId++, createdAt: new Date() };
      const index = rows.findIndex((r) => r.id === withId.id);

      if (index >= 0) rows[index] = withId;
      else rows.push(withId);

      return withId;
    }),
    delete: jest.fn(async (id: number) => {
      const index = rows.findIndex((row) => row.id === id);

      if (index < 0) return { affected: 0 };
      rows.splice(index, 1);

      return { affected: 1 };
    }),
  };
}

function setup(dictionary: Partial<IncomeDictionaryEntry>[] = []) {
  const settings = repo<{ id: number }>();
  const terms = repo(dictionary as IncomeDictionaryEntry[]);
  const notes = repo<{ id: number; text: string }>();
  const service = new IncomeService(
    settings as never,
    terms as never,
    notes as never,
  );

  return { service, settings, terms, notes };
}

describe('IncomeService', () => {
  it('creates the settings with the owner’s defaults on first use: 10 h, 300 questions, digest at 10 with 5 items, gpt last in the pool', async () => {
    const { service } = setup();
    const settings = await service.settings();

    expect(settings).toMatchObject({
      hoursPerWeek: 10,
      weeklyLlmLimit: 300,
      digestHour: 10,
      digestSize: 5,
      ideasWeekday: 1,
      remote: 'preferred',
      minHourlyRate: null,
      models: ['haiku', 'deepseek', 'qwen', 'gpt'],
    });
  });

  it('changes only what the patch names', async () => {
    const { service } = setup();

    await service.settings();
    const updated = await service.updateSettings({
      hoursPerWeek: 4,
      minHourlyRate: null,
      digestSize: undefined,
    });

    expect(updated).toMatchObject({
      hoursPerWeek: 4,
      minHourlyRate: null,
      digestSize: 5,
    });
  });

  it('gives a new word a generated placeholder and uses it at once', async () => {
    const { service } = setup();

    await service.addTerm({ term: 'bmazurme' });
    const entry = await service.addTerm({ term: 'ntlstl' });

    expect(entry.placeholder).toBe('ANON_2');
    expect((await service.anonymizer()).toLlm('bmazurme и ntlstl')).toBe(
      'ANON_1 и ANON_2',
    );
  });

  it('rebuilds the anonymizer after the dictionary changes', async () => {
    const { service } = setup();
    const entry = await service.addTerm({ term: 'bmazurme' });

    expect((await service.anonymizer()).toLlm('bmazurme')).toBe('ANON_1');

    await service.updateTerm(entry.id, { enabled: false });
    expect((await service.anonymizer()).toLlm('bmazurme')).toBe('bmazurme');

    await service.updateTerm(entry.id, { enabled: true });
    await service.removeTerm(entry.id);
    expect((await service.anonymizer()).toLlm('bmazurme')).toBe('bmazurme');
  });

  it('refuses a word already there in another case, a taken placeholder, and a placeholder that is a word of the dictionary', async () => {
    const { service } = setup([
      { id: 1, term: 'Bmazurme', placeholder: 'ANON_1', enabled: true },
    ]);

    await expect(service.addTerm({ term: 'bmazurme' })).rejects.toThrow(
      ConflictException,
    );
    await expect(
      service.addTerm({ term: 'ntlstl', placeholder: 'anon_1' }),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.addTerm({ term: 'ntlstl', placeholder: 'Bmazurme' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.addTerm({ term: 'ntlstl', placeholder: 'два слова' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('the page check shows the text a model would get and what would block it', async () => {
    const { service } = setup([
      { id: 1, term: 'bmazurme', placeholder: 'ANON_1', enabled: true },
    ]);

    expect(await service.check('github.com/bmazurme и bmazurme_x')).toEqual({
      text: 'github.com/ANON_1 и bmazurme_x',
      replaced: 1,
      leaks: ['b…e (8)'],
    });
    const anonymizer = await service.anonymizer();

    expect(() => anonymizer.toLlm('bmazurme_x')).toThrow(NotAnonymizedError);
  });

  it('keeps notes trimmed, refuses an empty one, and says when one to delete is gone', async () => {
    const { service } = setup();

    expect((await service.addNote('  не предлагать 1С  ')).text).toBe(
      'не предлагать 1С',
    );
    await expect(service.addNote('   ')).rejects.toThrow(BadRequestException);
    await expect(service.removeNote(99)).rejects.toThrow(NotFoundException);
  });
});
