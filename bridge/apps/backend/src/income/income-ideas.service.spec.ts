import { ConflictException, NotFoundException } from '@nestjs/common';

import { IncomeIdeasService } from './income-ideas.service';

const draft = (title: string) => ({
  title,
  problem: 'p',
  audience: '',
  whyOwner: '',
  firstStep: '',
  validation: '',
  revenue: '',
  effortHours: null,
});

function setup(
  options: {
    outcome?: unknown;
    settings?: Record<string, unknown>;
    existing?: Array<Record<string, unknown>>;
  } = {},
) {
  const rows: Array<Record<string, unknown>> = [...(options.existing ?? [])];
  let nextId = 100;
  const settings = {
    id: 1,
    enabled: true,
    timezone: 'Europe/Moscow',
    ideasWeekday: 1,
    digestHour: 10,
    ideasPerRun: 4,
    hoursPerWeek: 10,
    lastIdeasDate: null,
    lastIdeasAt: null,
    lastIdeasStatus: null,
    ...options.settings,
  };
  const ideas = {
    find: jest.fn(async () => [...rows].reverse()),
    findOneBy: jest.fn(
      async ({ id }: { id: number }) => rows.find((r) => r.id === id) ?? null,
    ),
    create: jest.fn((x: Record<string, unknown>) => ({ ...x })),
    save: jest.fn(
      async (x: Record<string, unknown> | Array<Record<string, unknown>>) => {
        for (const item of Array.isArray(x) ? x : [x]) {
          if (item.id === undefined) item.id = nextId++;
          const i = rows.findIndex((r) => r.id === item.id);

          if (i >= 0) rows[i] = item;
          else rows.push(item);
        }

        return x;
      },
    ),
  };
  const settingsRepo = {
    update: jest.fn(async (_where: unknown, patch: Record<string, unknown>) => {
      Object.assign(settings, patch);
    }),
  };
  const income = {
    settings: jest.fn(async () => settings),
    notes: jest.fn(async () => [{ text: 'не предлагать 1С' }]),
  };
  const profiles = { profileText: jest.fn(async () => 'профиль') };
  const llm = {
    ask: jest.fn(
      async () =>
        options.outcome ?? {
          ok: true,
          value: [draft('Первая'), draft('Вторая')],
          model: 'haiku',
          status: 'ответила haiku',
        },
    ),
  };
  const notifier = {
    send: jest.fn<Promise<boolean>, [string]>(async () => true),
  };
  const service = new IncomeIdeasService(
    ideas as never,
    settingsRepo as never,
    income as never,
    profiles as never,
    llm as never,
    notifier as never,
  );

  return { service, rows, settings, llm, notifier };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
// Monday 2026-12-28, 11:00 in Moscow.
const MONDAY_11 = new Date('2026-12-28T08:00:00Z');

describe('IncomeIdeasService', () => {
  it('stores the ideas a model wrote, with the model and the trigger, and records how the run went', async () => {
    const { service, rows, settings, llm } = setup();

    await service.generate('manual');

    expect(
      rows.map((r) => [r.title, r.status, r.model, r.trigger, r.iteration]),
    ).toEqual([
      ['Первая', 'new', 'haiku', 'manual', 1],
      ['Вторая', 'new', 'haiku', 'manual', 1],
    ]);
    expect(settings.lastIdeasStatus).toBe('по кнопке: ответила haiku');
    expect((llm.ask.mock.calls[0] as unknown[])[1]).toContain(
      '- не предлагать 1С',
    );
  });

  it('puts the owner’s 👍 and 👎 (with why) and the known titles into the next question', async () => {
    const { service, llm } = setup({
      existing: [
        { id: 1, title: 'Корпуса', status: 'liked', feedbackNote: null },
        {
          id: 2,
          title: 'Курсы',
          status: 'disliked',
          feedbackNote: 'не хочу преподавать',
        },
      ],
    });

    await service.generate('manual');

    const prompt = (llm.ask.mock.calls[0] as unknown[])[1] as string;

    expect(prompt).toContain('Ему понравились идеи:\n- Корпуса');
    expect(prompt).toContain('- Курсы — не хочу преподавать');
    expect(prompt).toContain('Уже предлагались (не повторяй):');
  });

  it('runs on the weekday from the digest hour once a day, marks the date first and tells the owner what came', async () => {
    const { service, settings, notifier, llm } = setup();

    await service.tick(MONDAY_11);
    await service.tick(MONDAY_11);

    expect(llm.ask).toHaveBeenCalledTimes(1);
    expect(settings.lastIdeasDate).toBe('2026-12-28');
    expect(notifier.send.mock.calls[0][0]).toContain('💡 Доход: 2 новых идей');
    expect(notifier.send.mock.calls[0][0]).toContain('ЧТО СДЕЛАТЬ');
  });

  it('does not run on another day, before the hour, or when switched off', async () => {
    const sunday = setup();

    await sunday.service.tick(new Date('2026-12-27T08:00:00Z'));
    expect(sunday.llm.ask).not.toHaveBeenCalled();

    const early = setup();

    await early.service.tick(new Date('2026-12-28T05:00:00Z'));
    expect(early.llm.ask).not.toHaveBeenCalled();

    const off = setup({ settings: { enabled: false } });

    await off.service.tick(MONDAY_11);
    expect(off.llm.ask).not.toHaveBeenCalled();
  });

  it('tells a failed weekly run once, with what to do for that reason', async () => {
    const { service, notifier } = setup({
      outcome: {
        ok: false,
        reason: 'budget',
        status: 'недельный лимит запросов (300) исчерпан',
      },
    });

    await service.tick(MONDAY_11);

    const text = notifier.send.mock.calls[0][0] as string;

    expect(text).toContain(
      'недельные идеи не получены — недельный лимит запросов (300) исчерпан',
    );
    expect(text).toContain('ЧТО СДЕЛАТЬ: поднимите лимит: /income_budget');
  });

  it('develops an idea into the next iteration and keeps the owner’s request on the original', async () => {
    const { service, rows, llm } = setup({
      existing: [
        {
          id: 5,
          title: 'Корпуса',
          problem: 'p',
          audience: '',
          whyOwner: '',
          firstStep: '',
          validation: '',
          revenue: '',
          iteration: 1,
          status: 'liked',
        },
      ],
      outcome: {
        ok: true,
        value: [draft('Корпуса v2')],
        model: 'deepseek',
        status: 'ответила deepseek',
      },
    });

    await service.develop(5, 'только B2B');
    await flush();
    await flush();

    expect((llm.ask.mock.calls[0] as unknown[])[1]).toContain(
      'Что он просит изменить: только B2B',
    );
    expect(rows.find((r) => r.title === 'Корпуса v2')).toMatchObject({
      parentId: 5,
      iteration: 2,
      trigger: 'develop',
      model: 'deepseek',
    });
    expect(rows.find((r) => r.id === 5)?.feedbackNote).toBe('только B2B');
  });

  it('refuses a second run while one is going, and a missing idea', async () => {
    let release: (value: unknown) => void = () => undefined;
    const { service, llm } = setup();

    llm.ask.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    service.startManual();

    expect(() => service.startManual()).toThrow(ConflictException);
    expect((await service.state()).running).toBe(true);

    // The model is asked after the profile and the notes are read.
    while (llm.ask.mock.calls.length === 0) await flush();

    release({ ok: true, value: [], model: 'haiku', status: 'ok' });
    await flush();
    await flush();

    expect((await service.state()).running).toBe(false);
    await expect(service.develop(999, null)).rejects.toThrow(NotFoundException);
  });

  it('keeps the owner’s mark and his word why', async () => {
    const { service, rows } = setup({
      existing: [{ id: 3, title: 'x', status: 'new', feedbackNote: null }],
    });

    await service.feedback(3, 'disliked', '  не моё  ');

    expect(rows[0]).toMatchObject({
      status: 'disliked',
      feedbackNote: 'не моё',
    });
  });

  it('tells every listener what a run stored, who started it — and a weekly run with a listener leaves the summary to it', async () => {
    const { service, notifier } = setup();
    const reports: unknown[] = [];

    service.onRun(async (report) => {
      reports.push(report);
    });
    await service.tick(MONDAY_11);

    expect(reports).toEqual([
      expect.objectContaining({
        trigger: 'schedule',
        origin: 'schedule',
        ideas: [
          expect.objectContaining({ title: 'Первая', id: expect.any(Number) }),
          expect.objectContaining({ title: 'Вторая' }),
        ],
      }),
    ]);
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('a failing listener does not break the run', async () => {
    const { service } = setup();

    service.onRun(async () => {
      throw new Error('telegram down');
    });

    await expect(service.generate('manual', 'telegram')).resolves.toMatchObject(
      { ok: true },
    );
    expect((await service.state()).running).toBe(false);
  });
});
