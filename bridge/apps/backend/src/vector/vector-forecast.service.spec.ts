import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
} from '../loop/telegram-callbacks';
import { DIRECTIONS } from './directions';
import type { SignalSource } from './signal-sources';
import { VectorForecastService } from './vector-forecast.service';

const DAY = 24 * 60 * 60_000;
const now = new Date('2026-12-18T10:00:00Z');

function build(
  over: {
    skills?: Array<{ skillId: string; level: number; confidence: number }>;
    scenarios?: jest.Mock;
    lastSignalsAt?: Date | null;
    lastForecastAt?: Date | null;
    llmEnabled?: boolean;
  } = {},
) {
  const settings = {
    id: 1,
    enabled: true,
    llmEnabled: over.llmEnabled ?? true,
    models: ['haiku', 'deepseek'],
    lastSignalsAt: over.lastSignalsAt ?? null,
    lastForecastAt: over.lastForecastAt ?? null,
    interests: [] as string[],
    interestsAskedAt: null as Date | null,
  };
  const db = {
    signals: [] as Array<Record<string, unknown>>,
    forecasts: [] as Array<Record<string, unknown>>,
    sources: new Map<string, Record<string, unknown>>(),
  };
  const vector = {
    settings: jest.fn(async () => settings),
    saveSettings: jest.fn(async () => settings),
    addStatusSection: jest.fn(),
  };
  const llm = {
    scenarios:
      over.scenarios ??
      jest.fn(async () => ({
        scenarios: new Map(),
        model: null,
        status: 'модели не справились — сценарии по шаблону',
      })),
  };
  const commands = new TelegramCommandRegistry();
  const callbacks = new TelegramCallbackRegistry();
  const telegram = {
    chatId: () => '42',
    request: jest.fn<
      Promise<{ ok: boolean; reason?: string }>,
      [string, Record<string, unknown>]
    >(async () => ({ ok: true })),
  };
  const notifier = {
    send: jest.fn<Promise<boolean>, [string]>(async () => true),
  };
  const skills = over.skills ?? [
    { skillId: 'technical.backend', level: 4, confidence: 0.6 },
    { skillId: 'technical.infra', level: 3, confidence: 0.5 },
  ];
  const service = new VectorForecastService(
    vector as never,
    { githubTokens: async () => ({ tokens: [], own: false }) } as never,
    llm as never,
    { find: async () => skills, count: async () => skills.length } as never,
    { findOne: async () => ({ id: 7 }) } as never,
    {
      insert: async (rows: Array<Record<string, unknown>>) => {
        db.signals.push(...rows);
      },
      find: async () => db.signals,
    } as never,
    {
      insert: async (rows: Array<Record<string, unknown>>) => {
        db.forecasts.push(...rows);
      },
      findOne: async () =>
        db.forecasts.length === 0
          ? null
          : { runAt: db.forecasts[db.forecasts.length - 1].runAt },
      find: async ({ where }: { where: { runAt: Date } }) =>
        db.forecasts.filter((row) => row.runAt === where.runAt),
    } as never,
    {
      findOne: async ({ where }: { where: { key: string } }) =>
        db.sources.get(where.key) ?? null,
      create: (value: Record<string, unknown>) => value,
      save: async (value: { key: string }) => {
        db.sources.set(value.key, value);
      },
      find: async () => [...db.sources.values()],
    } as never,
    {} as never,
    notifier as never,
    commands,
    callbacks,
    telegram as never,
  );

  service.onModuleInit();

  return {
    service,
    db,
    settings,
    vector,
    llm,
    commands,
    notifier,
    callbacks,
    telegram,
  };
}

const source = (key: string, fail = false): SignalSource => ({
  key,
  label: key,
  collect: async () => {
    if (fail) throw new Error(`${key} down`);

    return Object.fromEntries(DIRECTIONS.map((d, i) => [d.id, (i + 1) * 10]));
  },
});

describe('VectorForecastService', () => {
  describe('collectSignals', () => {
    it('stores a reading per direction and source, and sets the mark', async () => {
      const { service, db, settings } = build();
      const results = await service.collectSignals(now, [
        source('a'),
        source('b'),
      ]);

      expect(results.map((r) => r.ok)).toEqual([true, true]);
      expect(db.signals).toHaveLength(DIRECTIONS.length * 2);
      expect(settings.lastSignalsAt).toBe(now);
      expect(db.sources.get('signal:a')?.lastError).toBeNull();
    });

    it('keeps reading the others when one source fails, and names the failure', async () => {
      const { service, db } = build();
      const results = await service.collectSignals(now, [
        source('a', true),
        source('b'),
      ]);

      expect(results).toEqual([
        { key: 'a', ok: false, error: 'a down' },
        { key: 'b', ok: true },
      ]);
      expect(db.signals.every((row) => row.source === 'b')).toBe(true);
      expect(db.sources.get('signal:a')?.lastError).toBe('a down');
    });
  });

  describe('forecast', () => {
    it('refuses an empty profile and says what to do', async () => {
      const { service, db } = build({ skills: [] });
      const result = await service.forecast(now);

      expect(result.ok).toBe(false);
      expect(result.status).toContain('/vector_sync');
      expect(db.forecasts).toHaveLength(0);
    });

    it('stores five directions per horizon with template scenarios when no model answers, and says demand is not measured', async () => {
      const { service, db, settings } = build();
      const result = await service.forecast(now);

      expect(result.ok).toBe(true);
      expect(db.forecasts).toHaveLength(15);
      expect(result.status).toContain('спрос не измерен');
      expect(settings.lastForecastAt).toBe(now);
      expect(
        db.forecasts.every(
          (row) => row.method === 'rules' && row.probability === null,
        ),
      ).toBe(true);
      expect(db.forecasts[0].snapshotId).toBe(7);

      const top = result.lines.find(
        (line) => line.horizon === 1 && line.rank === 1,
      );

      expect(top?.firstStep).toBeTruthy();
    });

    it('uses a model’s scenarios and probabilities where it gave them, the template elsewhere', async () => {
      const scenarios = jest.fn(
        async (
          _models: string[],
          input: {
            horizons: Array<{
              horizon: number;
              candidates: Array<{ id: string }>;
            }>;
          },
        ) => {
          const first = input.horizons[0].candidates[0].id;

          return {
            scenarios: new Map([
              [
                `1:${first}`,
                {
                  assumptions: ['a'],
                  indicators: ['i'],
                  firstStep: 'шаг модели',
                  probability: 0.4,
                },
              ],
            ]),
            model: 'haiku',
            status: 'сценарии написала haiku',
          };
        },
      );
      const { service, db } = build({ scenarios });
      const result = await service.forecast(now);
      const modelRows = db.forecasts.filter(
        (row) => row.method === 'model:haiku',
      );

      expect(modelRows).toHaveLength(1);
      expect(modelRows[0].probability).toBe(0.4);
      expect(result.lines.some((line) => line.firstStep === 'шаг модели')).toBe(
        true,
      );
      expect(db.forecasts.filter((row) => row.method === 'rules').length).toBe(
        14,
      );
    });

    it('does not ask a model when the owner switched models off', async () => {
      const { service, llm } = build({ llmEnabled: false });

      await service.forecast(now);

      expect(llm.scenarios).not.toHaveBeenCalled();
    });

    it('feeds the model skill names and numbers only', async () => {
      const { service, llm } = build();

      await service.forecast(now);

      const input = (llm.scenarios as jest.Mock).mock.calls[0][1];

      expect(JSON.stringify(input)).not.toMatch(/evidence|answer|github/i);
      expect(input.skills[0]).toEqual({
        name: 'Серверная разработка',
        level: 4,
        confidence: 0.6,
      });
    });

    it('lets measured demand change the ranking at a long horizon', async () => {
      const { service, db } = build();

      await service.collectSignals(new Date(now.getTime() - 20 * DAY), [
        source('a'),
      ]);
      await service.collectSignals(now, [source('a')]);
      await service.forecast(now);

      const withDemand = db.forecasts.filter((row) => row.demand !== null);

      expect(withDemand.length).toBeGreaterThan(0);
      expect(withDemand.some((row) => row.momentum !== null)).toBe(true);
    });
  });

  describe('commands', () => {
    it('/vector_directions says there is no forecast, then shows one, and checks the horizon', async () => {
      const { service, commands } = build();

      expect(await commands.dispatch('/vector_directions', '')).toContain(
        'Прогноза ещё нет',
      );
      await service.forecast(now);
      expect(await commands.dispatch('/vector_directions', '')).toContain(
        'Через 3 года',
      );
      expect(await commands.dispatch('/vector_directions', '2')).not.toContain(
        'Через 1 год',
      );
      expect(await commands.dispatch('/vector_directions', '9')).toContain(
        '1, 2 или 3',
      );
    });

    it('/vector_forecast reads fresh signals once and reuses them within a day', async () => {
      const { commands, service, vector } = build({
        lastSignalsAt: new Date(now.getTime() - 3_600_000),
      });
      const spy = jest.spyOn(service, 'collectSignals');
      const answer = await commands.dispatch('/vector_forecast', '');

      expect(spy).not.toHaveBeenCalled();
      expect(answer).toContain('меньше суток');
      expect(vector.saveSettings).toHaveBeenCalled();
    });
  });

  describe('tick', () => {
    it('collects, forecasts and tells the owner when both are due', async () => {
      const { service, notifier } = build();

      jest.spyOn(service, 'signalSources').mockResolvedValue([source('a')]);
      await service.tick();

      expect(notifier.send).toHaveBeenCalledTimes(1);
      expect(notifier.send.mock.calls[0][0]).toContain('ежемесячный прогноз');
    });

    it('does nothing when neither mark is due', async () => {
      const { service, notifier } = build({
        lastSignalsAt: new Date(Date.now() - DAY),
        lastForecastAt: new Date(Date.now() - DAY),
      });
      const spy = jest.spyOn(service, 'signalSources');

      await service.tick();

      expect(spy).not.toHaveBeenCalled();
      expect(notifier.send).not.toHaveBeenCalled();
    });

    it('tells the owner what to do when no demand source could be read, and still forecasts', async () => {
      const { service, notifier, db } = build();

      jest
        .spyOn(service, 'signalSources')
        .mockResolvedValue([source('a', true), source('b', true)]);
      await service.tick();

      expect(notifier.send.mock.calls[0][0]).toContain('ЧТО СДЕЛАТЬ');
      expect(db.forecasts.length).toBe(15);
    });

    it('does not run when Vector is off', async () => {
      const { service, settings, notifier } = build();

      settings.enabled = false;
      await service.tick();

      expect(notifier.send).not.toHaveBeenCalled();
    });
  });

  it('adds its lines to /vector', async () => {
    const { service, vector } = build();

    await service.collectSignals(now, [source('a', true)]);

    const section = vector.addStatusSection.mock.calls[0][0] as () => Promise<
      string[]
    >;
    const lines = await section();

    expect(lines.join('\n')).toContain('прогноза ещё нет');
    expect(lines.join('\n')).toContain('signal:a: a down');
  });

  describe('the owner’s interests (asked by the bot, once)', () => {
    it('asks which directions interest them right after the first forecast, with buttons, and only once', async () => {
      const { service, telegram, settings } = build();

      jest.spyOn(service, 'signalSources').mockResolvedValue([source('a')]);
      await service.tick();

      expect(telegram.request).toHaveBeenCalledTimes(1);

      const body = telegram.request.mock.calls[0][1] as {
        chat_id: string;
        text: string;
        reply_markup: { inline_keyboard: unknown[][] };
      };

      expect(body.chat_id).toBe('42');
      expect(body.text).toContain('какие из этих направлений вам интересны');
      expect(body.reply_markup.inline_keyboard.flat()).toContainEqual({
        text: 'Готово',
        callback_data: 'vdr:ok',
      });
      expect(settings.interestsAskedAt).toBeTruthy();

      settings.lastForecastAt = new Date(Date.now() - 40 * DAY);
      await service.tick();
      expect(telegram.request).toHaveBeenCalledTimes(1);
    });

    it('toggles marks by button and says what is marked; refuses a direction that does not exist', async () => {
      const { callbacks, settings } = build();

      expect(await callbacks.dispatch('vdr:t:devops-sre')).toContain(
        'Отмечено: DevOps / SRE',
      );
      expect(settings.interests).toEqual(['devops-sre']);
      expect(await callbacks.dispatch('vdr:t:devops-sre')).toContain(
        'Отметок нет',
      );
      expect(settings.interests).toEqual([]);
      expect(await callbacks.dispatch('vdr:t:nope')).toContain('Не понял');
    });

    it('«Готово» confirms, marks the question as asked and recomputes the forecast with the marks lifted and starred', async () => {
      const { callbacks, service, settings, db } = build();

      await callbacks.dispatch('vdr:t:tech-founder');

      const answer = await callbacks.dispatch('vdr:ok');

      await new Promise((resolve) => setImmediate(resolve));

      expect(answer).toContain('Учту: Технический основатель');
      expect(settings.interestsAskedAt).toBeTruthy();
      expect(db.forecasts.length).toBeGreaterThan(0);

      const { lines } = await service.latest();

      expect(
        lines.find((line) => line.directionName === 'Технический основатель')
          ?.interested,
      ).toBe(true);
      expect(
        lines.find((line) => line.directionName === 'DevOps / SRE')?.interested,
      ).toBe(false);
    });

    it('/vector_interests asks again; a Telegram that refuses is reported, not hidden', async () => {
      const { commands, telegram } = build();

      expect(await commands.dispatch('/vector_interests', '')).toContain(
        'Отправил',
      );
      telegram.request.mockResolvedValueOnce({ ok: false, reason: 'blocked' });
      expect(await commands.dispatch('/vector_interests', '')).toContain(
        'blocked',
      );
    });
  });
});
