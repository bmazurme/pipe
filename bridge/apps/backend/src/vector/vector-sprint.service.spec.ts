import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
} from '../loop/telegram-callbacks';
import * as sources from './sprint-sources';
import { VectorSprintService } from './vector-sprint.service';

jest.mock('./sprint-sources', () => ({
  ...jest.requireActual('./sprint-sources'),
  githubRepoCandidates: jest.fn(),
}));

const github = sources.githubRepoCandidates as jest.Mock;
// Monday 2026-12-21 09:30 in Moscow.
const monday = new Date('2026-12-21T06:30:00Z');

const habrRow = (id: number, title: string) => ({
  id,
  title,
  link: `https://habr.com/${id}`,
  tags: ['docker'],
  author: 'au',
});
const repo = (ref: string) => ({
  source: 'github' as const,
  kind: 'repo' as const,
  ref,
  title: ref,
  url: `https://github.com/${ref}`,
  tags: [],
  author: null,
  relevance: 1.5,
  minutes: 40,
});

function build(
  over: {
    habrRows?: Array<ReturnType<typeof habrRow>>;
    lines?: unknown[];
    skills?: unknown[];
    // What reading the profile / computing the forecast by the service itself adds.
    afterRefresh?: unknown[];
    afterForecast?: unknown[];
    sendOk?: boolean;
    past?: Array<Record<string, unknown>>;
    settings?: Record<string, unknown>;
    chat?: string | null;
  } = {},
) {
  const settings = {
    id: 1,
    enabled: true,
    chatId: null as string | null,
    timezone: 'Europe/Moscow',
    sprintEnabled: true,
    sprintWeekday: 1,
    sprintHour: 9,
    sprintItems: 4,
    githubLogins: ['me'] as string[],
    lastSyncAt: null as Date | null,
    ...over.settings,
  };
  const db = {
    sprints: [] as Array<Record<string, any>>,
    items: [...(over.past ?? [])] as Array<Record<string, any>>,
    seq: 100,
  };
  const vector = {
    settings: jest.fn(async () => settings),
    saveSettings: jest.fn(async () => settings),
    addStatusSection: jest.fn(),
  };
  const forecastLines: unknown[] = [
    ...(over.lines ?? [
      {
        horizon: 1,
        rank: 1,
        directionName: 'DevOps / SRE',
        gaps: [
          { skillId: 'technical.infra', have: 2, need: 4 },
          { skillId: 'technical.security', have: 1, need: 3 },
        ],
      },
    ]),
  ];
  const skillRows: unknown[] = [
    ...(over.skills ?? [
      { skillId: 'technical.infra', level: 2, confidence: 0.5 },
    ]),
  ];
  const forecast = {
    latest: jest.fn(async () => ({
      runAt: new Date(),
      lines: forecastLines,
    })),
    forecast: jest.fn(async () => {
      forecastLines.push(...(over.afterForecast ?? []));

      return { ok: true, status: '', lines: [] };
    }),
  };
  const profileService = {
    githubTokens: async () => ({ tokens: [], own: false }),
    refresh: jest.fn(async () => {
      skillRows.push(...(over.afterRefresh ?? []));

      return [];
    }),
  };
  const telegram = {
    request: jest.fn<
      Promise<{ ok: boolean; reason?: string; result?: unknown }>,
      [string, Record<string, unknown>]
    >(async () =>
      over.sendOk === false
        ? { ok: false, reason: 'blocked' }
        : { ok: true, result: { message_id: 5 } },
    ),
    chatId: jest.fn(() => (over.chat === undefined ? '111' : over.chat)),
  };
  const sprints = {
    findOne: jest.fn(
      async ({ where }: { where: { weekKey: string } }) =>
        db.sprints.find((row) => row.weekKey === where.weekKey) ?? null,
    ),
    create: (value: Record<string, unknown>) => value,
    save: jest.fn(async (value: Record<string, any>) => {
      if (!value.id) {
        value.id = ++db.seq;
        db.sprints.push(value);
      }

      return value;
    }),
    delete: jest.fn(async ({ id }: { id: number }) => {
      db.sprints = db.sprints.filter((row) => row.id !== id);
    }),
    find: jest.fn(async () => [...db.sprints].reverse()),
  };
  const items = {
    find: jest.fn(async (opts: { where?: { sprintId: number } } = {}) =>
      opts.where
        ? db.items
            .filter((row) => row.sprintId === opts.where?.sprintId)
            .sort((a, b) => a.position - b.position)
        : [...db.items].reverse(),
    ),
    findOne: jest.fn(
      async ({ where }: { where: { id: number } }) =>
        db.items.find((row) => row.id === where.id) ?? null,
    ),
    create: (value: Record<string, unknown>) => value,
    save: jest.fn(async (rows: Array<Record<string, any>>) => {
      for (const row of rows) {
        row.id = ++db.seq;
        db.items.push(row);
      }

      return rows;
    }),
    delete: jest.fn(async ({ sprintId }: { sprintId: number }) => {
      db.items = db.items.filter((row) => row.sprintId !== sprintId);
    }),
    update: jest.fn(
      async ({ id }: { id: number }, patch: Record<string, unknown>) => {
        Object.assign(db.items.find((row) => row.id === id) ?? {}, patch);
      },
    ),
  };
  const builder = {
    where: () => builder,
    andWhere: () => builder,
    orderBy: () => builder,
    limit: () => builder,
    getMany: async () => over.habrRows ?? [],
  };
  const commands = new TelegramCommandRegistry();
  const callbacks = new TelegramCallbackRegistry();
  const notifier = {
    send: jest.fn<Promise<boolean>, [string]>(async () => true),
  };
  const service = new VectorSprintService(
    vector as never,
    forecast as never,
    profileService as never,
    telegram as never,
    sprints as never,
    items as never,
    { find: async () => skillRows } as never,
    { createQueryBuilder: () => builder } as never,
    notifier as never,
    commands,
    callbacks,
  );

  service.onModuleInit();

  return {
    service,
    db,
    settings,
    telegram,
    notifier,
    commands,
    callbacks,
    forecast,
    profileService,
  };
}

beforeEach(() => {
  github.mockReset();
  github.mockResolvedValue([repo('o/devops-repo')]);
});

describe('VectorSprintService.build', () => {
  it('sends a sprint: material for the gaps from both sources, plus a practice item, with buttons', async () => {
    // Three of the skill's words (docker, kubernetes, мониторинг) beat the one repository, and the security skill is left to GitHub.
    const { service, telegram, db } = build({
      habrRows: [habrRow(1, 'Docker, Kubernetes и мониторинг на практике')],
    });
    github.mockImplementation(async (topics: string[]) => [
      repo(`o/${topics[0]}-repo`),
    ]);

    const outcome = await service.build(monday);

    expect(outcome.status).toBe('sent');
    expect(db.sprints[0]).toMatchObject({
      weekKey: '2026-W52',
      sentAt: monday,
      targets: ['technical.infra', 'technical.security'],
    });

    const kinds = db.items.map((row) => row.kind);

    expect(kinds[kinds.length - 1]).toBe('practice');
    expect(db.items.some((row) => row.source === 'habr')).toBe(true);
    expect(db.items.some((row) => row.source === 'github')).toBe(true);

    const body = telegram.request.mock.calls[0][1] as {
      chat_id: string;
      text: string;
      reply_markup: { inline_keyboard: unknown[][] };
    };

    expect(body.chat_id).toBe('111');
    expect(body.text).toContain('спринт недели 2026-W52');
    expect(body.reply_markup.inline_keyboard).toHaveLength(db.items.length);
  });

  it('sends only one sprint a week', async () => {
    const { service, telegram } = build({ habrRows: [habrRow(1, 'Docker')] });

    await service.build(monday);

    const again = await service.build(new Date(monday.getTime() + 86_400_000));

    expect(again.status).toBe('exists');
    expect(telegram.request).toHaveBeenCalledTimes(1);
  });

  it('says there is nothing to aim at when there is no forecast and no weak skills', async () => {
    const { service, telegram } = build({ lines: [], skills: [] });
    const outcome = await service.build(monday);

    expect(outcome.status).toBe('no-targets');
    expect(telegram.request).not.toHaveBeenCalled();
  });

  it('keeps going when GitHub fails (Habr’s share is still sent) and says so', async () => {
    github.mockRejectedValue(new Error('GitHub: исчерпан лимит'));

    const { service, telegram, db } = build({
      habrRows: [habrRow(1, 'Docker')],
    });

    await service.build(monday);

    const text = (telegram.request.mock.calls[0][1] as { text: string }).text;

    expect(db.items.some((row) => row.source === 'habr')).toBe(true);
    expect(text).toContain('⚠️ GitHub — GitHub: исчерпан лимит');
  });

  it('sends the practice item with a «ЧТО СДЕЛАТЬ» block when no source answers', async () => {
    github.mockRejectedValue(new Error('down'));

    const { service, telegram, db } = build({ habrRows: [] });
    const outcome = await service.build(monday);

    expect(outcome.status).toBe('sent');
    expect(db.items.map((row) => row.kind)).toEqual(['practice']);
    expect(
      (telegram.request.mock.calls[0][1] as { text: string }).text,
    ).toContain('ЧТО СДЕЛАТЬ');
  });

  it('never offers material of an earlier sprint again', async () => {
    const { service, db } = build({
      habrRows: [habrRow(1, 'Docker один'), habrRow(2, 'Docker два')],
      past: [
        {
          id: 1,
          sprintId: 1,
          source: 'habr',
          ref: '1',
          feedback: null,
          tags: [],
          title: 't',
          author: null,
        },
      ],
    });

    github.mockResolvedValue([]);
    await service.build(monday);

    expect(
      db.items.filter((row) => row.source === 'habr').map((row) => row.ref),
    ).toContain('2');
    expect(
      db.items.filter((row) => row.sprintId > 100 && row.ref === '1'),
    ).toHaveLength(0);
  });

  it('takes the sprint back when Telegram does not accept it, so the next tick tries again', async () => {
    const { service, db } = build({
      sendOk: false,
      habrRows: [habrRow(1, 'Docker')],
    });
    const outcome = await service.build(monday);

    expect(outcome.status).toBe('failed');
    expect(db.sprints).toHaveLength(0);
    expect(db.items).toHaveLength(0);
  });

  it('writes to the bound chat when there is one', async () => {
    const { service, telegram } = build({
      settings: { chatId: '-100' },
      habrRows: [habrRow(1, 'Docker')],
    });

    await service.build(monday);

    expect(
      (telegram.request.mock.calls[0][1] as { chat_id: string }).chat_id,
    ).toBe('-100');
  });
});

describe('VectorSprintService.tick', () => {
  it('builds on the sprint day after the sprint hour', async () => {
    const { service, db } = build({ habrRows: [habrRow(1, 'Docker')] });

    await service.tick(monday);

    expect(db.sprints).toHaveLength(1);
  });

  it('waits before the hour, and does nothing on an earlier day', async () => {
    const { service, db } = build({ habrRows: [habrRow(1, 'Docker')] });

    await service.tick(new Date('2026-12-21T04:30:00Z')); // 07:30 Moscow
    await service.tick(new Date('2026-12-20T12:00:00Z')); // Sunday of the week before

    expect(db.sprints).toHaveLength(0);
  });

  it('catches up on a later weekday when Monday was missed, but not at the weekend', async () => {
    const first = build({ habrRows: [habrRow(1, 'Docker')] });

    await first.service.tick(new Date('2026-12-23T09:00:00Z')); // Wednesday
    expect(first.db.sprints).toHaveLength(1);

    const second = build({ habrRows: [habrRow(1, 'Docker')] });

    await second.service.tick(new Date('2026-12-26T09:00:00Z')); // Saturday
    expect(second.db.sprints).toHaveLength(0);
  });

  it('does not build twice in a week', async () => {
    const { service, telegram } = build({ habrRows: [habrRow(1, 'Docker')] });

    await service.tick(monday);
    await service.tick(new Date(monday.getTime() + 3_600_000));

    expect(telegram.request).toHaveBeenCalledTimes(1);
  });

  it('tells the owner once, with what to do, when no sprint could be built', async () => {
    const { service, notifier } = build({ lines: [], skills: [] });

    await service.tick(monday);
    await service.tick(new Date(monday.getTime() + 3_600_000));

    expect(notifier.send).toHaveBeenCalledTimes(1);
    expect(notifier.send.mock.calls[0][0]).toContain('ЧТО СДЕЛАТЬ');
  });

  it('sends the Sunday summary once', async () => {
    const { service, telegram, db } = build({
      habrRows: [habrRow(1, 'Docker')],
    });

    await service.tick(monday);
    db.items[0].doneAt = new Date();
    telegram.request.mockClear();

    const sunday = new Date('2026-12-27T16:00:00Z'); // 19:00 Moscow

    await service.tick(sunday);
    await service.tick(sunday);

    expect(telegram.request).toHaveBeenCalledTimes(1);
    expect(
      (telegram.request.mock.calls[0][1] as { text: string }).text,
    ).toContain('итоги недели 2026-W52 — сделано 1 из');
    expect(db.sprints[0].summarySentAt).toBeTruthy();
  });

  it('does nothing when sprints or Vector are off', async () => {
    const off = build({ settings: { sprintEnabled: false } });

    await off.service.tick(monday);
    expect(off.db.sprints).toHaveLength(0);

    const disabled = build({ settings: { enabled: false } });

    await disabled.service.tick(monday);
    expect(disabled.db.sprints).toHaveLength(0);
  });
});

describe('buttons and commands', () => {
  async function sent() {
    const ctx = build({ habrRows: [habrRow(1, 'Docker')] });

    await ctx.service.build(monday);

    return { ...ctx, id: ctx.db.items[0].id as number };
  }

  it('marks 👍/👎 (pressing again takes it back) and ✅', async () => {
    const { callbacks, db, id } = await sent();

    expect(await callbacks.dispatch(`vsp:up:${id}`)).toContain('больше такого');
    expect(db.items[0].feedback).toBe(1);
    expect(await callbacks.dispatch(`vsp:up:${id}`)).toContain('Отметка снята');
    expect(db.items[0].feedback).toBeNull();
    expect(await callbacks.dispatch(`vsp:down:${id}`)).toContain(
      'меньше такого',
    );
    expect(db.items[0].feedback).toBe(-1);
    expect(await callbacks.dispatch(`vsp:done:${id}`)).toContain('Сделано');
    expect(db.items[0].doneAt).toBeTruthy();
    expect(await callbacks.dispatch(`vsp:done:${id}`)).toContain('снята');
    expect(db.items[0].doneAt).toBeNull();
    expect(await callbacks.dispatch('vsp:up:99999')).toContain('удалён');
    expect(await callbacks.dispatch('vsp:wat:1')).toContain('Не понял');
  });

  it('/vector_sprint says there was none, then shows the sprint with the figures', async () => {
    const { commands, service } = build({ habrRows: [habrRow(1, 'Docker')] });

    expect(await commands.dispatch('/vector_sprint', '')).toContain(
      'Спринтов ещё не было',
    );
    await service.build(monday);
    expect(await commands.dispatch('/vector_sprint', '')).toContain(
      'сделано 0 из',
    );
  });

  it('/vector_sprint_now builds, and says so when this week’s is already sent', async () => {
    const { commands } = build({ habrRows: [habrRow(1, 'Docker')] });

    jest.useFakeTimers({ now: monday });

    try {
      expect(await commands.dispatch('/vector_sprint_now', '')).toContain(
        'Спринт отправлен',
      );
      expect(await commands.dispatch('/vector_sprint_now', '')).toContain(
        'уже отправлен',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('/vector_sprint_plan shows, sets weekday, hour and count, switches off and rejects nonsense', async () => {
    const { commands, settings } = build();

    expect(await commands.dispatch('/vector_sprint_plan', '')).toContain(
      'понедельник в 09:00',
    );
    expect(await commands.dispatch('/vector_sprint_plan', 'ср 18 5')).toContain(
      'среду в 18:00',
    );
    expect(settings).toMatchObject({
      sprintWeekday: 3,
      sprintHour: 18,
      sprintItems: 5,
    });
    expect(await commands.dispatch('/vector_sprint_plan', 'off')).toContain(
      'выключены',
    );
    expect(settings.sprintEnabled).toBe(false);
    expect(await commands.dispatch('/vector_sprint_plan', 'on')).toContain(
      'среду',
    );
    expect(await commands.dispatch('/vector_sprint_plan', 'xx 99 1')).toContain(
      'Не понял',
    );
    expect(settings.sprintHour).toBe(18);
  });

  it('adds a line to /vector', async () => {
    const { service } = build();
    const lines = await service.statusLines();

    expect(lines.join('\n')).toContain('понедельник в 09:00, 4 пунктов');
    expect(lines.join('\n')).toContain('ещё не было');
  });
});

describe('VectorSprintService makes what it stands on by itself', () => {
  it('reads the profile and computes the forecast when neither exists, then sends the sprint — no command needed', async () => {
    const { service, profileService, forecast, telegram } = build({
      skills: [],
      lines: [],
      afterRefresh: [{ skillId: 'technical.infra', level: 2, confidence: 0.5 }],
      afterForecast: [
        {
          horizon: 1,
          rank: 1,
          directionName: 'DevOps / SRE',
          gaps: [{ skillId: 'technical.infra', have: 2, need: 4 }],
        },
      ],
      habrRows: [habrRow(1, 'Docker и мониторинг')],
    });
    const outcome = await service.build(monday);

    expect(profileService.refresh).toHaveBeenCalledTimes(1);
    expect(forecast.forecast).toHaveBeenCalledTimes(1);
    expect(outcome.status).toBe('sent');
    expect(telegram.request).toHaveBeenCalledTimes(1);
  });

  it('computes only the forecast when the profile is there', async () => {
    const { service, profileService, forecast } = build({
      lines: [],
      afterForecast: [
        {
          horizon: 1,
          rank: 1,
          directionName: 'X',
          gaps: [{ skillId: 'technical.infra', have: 1, need: 4 }],
        },
      ],
    });

    await service.build(monday);

    expect(profileService.refresh).not.toHaveBeenCalled();
    expect(forecast.forecast).toHaveBeenCalledTimes(1);
  });

  it('does not read GitHub again within six hours while there is still nothing to build from', async () => {
    const { service, profileService } = build({ skills: [], lines: [] });

    await service.build(monday);
    // The read set the mark (as the real one does).
    const again = build({
      skills: [],
      lines: [],
      settings: { lastSyncAt: new Date(monday.getTime() - 3_600_000) },
    });

    await again.service.build(monday);

    expect(profileService.refresh).toHaveBeenCalledTimes(1);
    expect(again.profileService.refresh).not.toHaveBeenCalled();
  });

  it('does not read a profile when no GitHub account is set', async () => {
    const { service, profileService } = build({
      skills: [],
      lines: [],
      settings: { githubLogins: [] },
    });

    await service.build(monday);

    expect(profileService.refresh).not.toHaveBeenCalled();
  });

  it('survives a failing read and tells the owner to answer the interview instead of to run commands', async () => {
    const { service, profileService, notifier } = build({
      skills: [],
      lines: [],
    });

    profileService.refresh.mockRejectedValue(new Error('GitHub down'));
    await service.tick(monday);

    const text = notifier.send.mock.calls[0][0];

    expect(text).toContain('ЧТО СДЕЛАТЬ');
    expect(text).toContain('вопросы интервью');
    expect(text).not.toContain('/vector_sync');
  });
});
