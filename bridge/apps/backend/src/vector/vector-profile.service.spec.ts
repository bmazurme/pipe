import { TelegramCommandRegistry } from '../loop/telegram-callbacks';
import * as collector from './github-collector';
import type { RepoFact } from './evidence-rules';
import { VectorProfileService, digestsOf } from './vector-profile.service';

jest.mock('./github-collector', () => ({
  ...jest.requireActual('./github-collector'),
  collectGithub: jest.fn(),
}));

const collect = collector.collectGithub as jest.Mock;

const repoFact = (ref: string, over: Partial<RepoFact> = {}): RepoFact => ({
  ref,
  languages: { TypeScript: 9000, Dockerfile: 1000 },
  topics: ['docker'],
  sizeKb: 800,
  pushedAt: new Date(),
  ...over,
});

// In-memory stand-ins for the repositories the service uses (just what it calls).
function build(
  over: {
    logins?: string[];
    llm?: Partial<{ refine: jest.Mock }>;
    secret?: string | null | Error;
    loopToken?: string;
  } = {},
) {
  const settings = {
    id: 1,
    enabled: true,
    githubLogins: over.logins ?? ['me'],
    llmEnabled: true,
    newReposPrivate: true,
    answersToModel: false,
    models: ['haiku', 'deepseek'],
    lastSyncAt: null as Date | null,
  };
  const db = {
    sources: new Map<string, Record<string, unknown>>(),
    evidence: [] as Array<Record<string, unknown>>,
    skills: new Map<string, Record<string, unknown>>(),
    snapshots: [] as Array<Record<string, unknown>>,
    overrides: [] as Array<{
      skillId: string;
      level: number;
      note: string | null;
    }>,
  };
  const manager = {
    transaction: async (fn: (m: unknown) => Promise<void>) => fn(manager),
    delete: async (
      entity: { name: string },
      where: Record<string, unknown>,
    ) => {
      if (entity.name === 'VectorEvidence') {
        db.evidence = db.evidence.filter(
          (row) => row.sourceKey !== where.sourceKey,
        );
      } else {
        // Not(In([...])): the operator wraps the operator.
        const keep = (where.skillId as { _value: { _value: string[] } })._value
          ._value;

        for (const id of [...db.skills.keys()])
          if (!keep.includes(id)) db.skills.delete(id);
      }
    },
    clear: async () => db.skills.clear(),
    insert: async (_e: unknown, rows: Array<Record<string, unknown>>) => {
      db.evidence.push(...rows);
    },
    create: (_e: unknown, value: Record<string, unknown>) => value,
    save: async (value: { skillId: string }) => {
      db.skills.set(value.skillId, value);
    },
  };
  const sources = {
    findOne: jest.fn(
      async ({ where }: { where: { key: string } }) =>
        db.sources.get(where.key) ?? null,
    ),
    create: jest.fn((value: Record<string, unknown>) => value),
    save: jest.fn(async (value: { key: string }) => {
      db.sources.set(value.key, value);
    }),
    find: jest.fn(async () => [...db.sources.values()]),
    delete: jest.fn(async ({ key }: { key: { _value: string[] } }) => {
      for (const k of key._value) db.sources.delete(k);
    }),
  };
  const evidence = {
    manager,
    find: jest.fn(async () => db.evidence),
    delete: jest.fn(
      async ({ sourceKey }: { sourceKey: { _value: string[] } }) => {
        db.evidence = db.evidence.filter(
          (row) => !sourceKey._value.includes(row.sourceKey as string),
        );
      },
    ),
  };
  const skills = {
    manager,
    find: jest.fn(async () => [...db.skills.values()]),
    count: jest.fn(async () => db.skills.size),
  };
  const snapshots = {
    findOne: jest.fn(async () => db.snapshots[db.snapshots.length - 1] ?? null),
    create: jest.fn((value: Record<string, unknown>) => value),
    save: jest.fn(async (value: Record<string, unknown>) => {
      db.snapshots.push(value);
    }),
  };
  const vector = {
    settings: jest.fn(async () => settings),
    saveSettings: jest.fn(async () => settings),
    addStatusSection: jest.fn(),
  };
  const llm = {
    refine:
      over.llm?.refine ??
      jest.fn(async () => ({
        refinements: new Map(),
        model: null,
        status: 'модели не справились',
      })),
  };
  const notifier = { send: jest.fn(async () => true) };
  const commands = new TelegramCommandRegistry();
  const service = new VectorProfileService(
    vector as never,
    sources as never,
    evidence as never,
    skills as never,
    snapshots as never,
    llm as never,
    notifier as never,
    { get: () => over.loopToken } as never,
    commands,
    {
      findValueByName: jest.fn(async () => {
        if (over.secret instanceof Error) throw over.secret;

        return over.secret ?? null;
      }),
    } as never,
    { ownerId: jest.fn(async () => 1) } as never,
    { find: jest.fn(async () => db.overrides) } as never,
  );

  service.onModuleInit();

  return { service, settings, db, llm, notifier, commands, vector, evidence };
}

beforeEach(() => collect.mockReset());

describe('VectorProfileService.sync', () => {
  it('stores evidence per account, replaces it on the next read, and marks the read', async () => {
    const { service, db, settings } = build();

    collect.mockResolvedValue([repoFact('me/a'), repoFact('me/b')]);

    const first = await service.sync();

    expect(first).toEqual([{ key: 'github:me', ok: true, items: 2 }]);
    expect(db.evidence.length).toBeGreaterThanOrEqual(4);
    expect(settings.lastSyncAt).toBeInstanceOf(Date);

    const before = db.evidence.length;

    collect.mockResolvedValue([repoFact('me/a')]);
    await service.sync();

    expect(db.evidence.length).toBeLessThan(before);
    expect(db.sources.get('github:me')).toMatchObject({
      items: 1,
      lastError: null,
    });
  });

  it('keeps the old evidence of an account that fails, names the reason, and still reads the others', async () => {
    const { service, db } = build({ logins: ['me', 'you'] });

    collect.mockResolvedValue([repoFact('me/a')]);
    await service.sync();

    const kept = db.evidence.filter(
      (row) => row.sourceKey === 'github:me',
    ).length;

    collect.mockImplementation(async (login: string) => {
      if (login === 'me') throw new Error('GitHub 502');

      return [repoFact('you/x')];
    });

    const results = await service.sync();

    expect(results).toEqual([
      expect.objectContaining({
        key: 'github:me',
        ok: false,
        error: 'GitHub 502',
      }),
      expect.objectContaining({ key: 'github:you', ok: true }),
    ]);
    expect(
      db.evidence.filter((row) => row.sourceKey === 'github:me'),
    ).toHaveLength(kept);
    expect(db.sources.get('github:me')).toMatchObject({
      lastError: 'GitHub 502',
    });
  });
});

describe('VectorProfileService GitHub tokens', () => {
  it('tries the owner’s own token from Secrets first, then the loop’s, and says which it has', async () => {
    const { service } = build({
      secret: ' ghp_mine ',
      loopToken: 'ghp_loop',
    });

    collect.mockResolvedValue([repoFact('me/a')]);
    await service.sync();

    expect(collect).toHaveBeenCalledWith('me', ['ghp_mine', 'ghp_loop']);
    expect((await service.statusLines())[0]).toContain(
      'VECTOR_GITHUB_TOKEN из Secrets',
    );
    expect((await service.statusLines())[1]).toContain('приватные');
  });

  it('goes on with the loop’s token, or none, when the secret is missing, blank or unreadable — and never throws', async () => {
    for (const secret of [null, '   ', new Error('decrypt failed')]) {
      const { service } = build({ secret, loopToken: 'ghp_loop' });

      collect.mockReset();
      collect.mockResolvedValue([repoFact('me/a')]);
      await service.sync();

      expect(collect).toHaveBeenCalledWith('me', ['ghp_loop']);
      expect((await service.statusLines())[0]).toContain('в Secrets не найден');
    }

    const bare = build();

    collect.mockReset();
    collect.mockResolvedValue([]);
    await bare.service.sync();

    expect(collect).toHaveBeenCalledWith('me', []);
  });

  it('never repeats a token and never prints one', async () => {
    const { service } = build({ secret: 'same', loopToken: 'same' });

    collect.mockResolvedValue([]);
    await service.sync();

    expect(collect).toHaveBeenCalledWith('me', ['same']);
    expect((await service.statusLines()).join('\n')).not.toContain('same');
  });
});

describe('VectorProfileService.rebuild', () => {
  it('builds the profile from counters when no model answers, and says so', async () => {
    const { service, db } = build();

    collect.mockResolvedValue([repoFact('me/a')]);
    await service.sync();

    const built = await service.rebuild();

    expect(built.changed).toBe(true);
    expect(built.status).toContain('модели не справились');
    expect(db.skills.get('technical.backend')).toMatchObject({
      method: 'counters',
    });
    expect(db.snapshots).toHaveLength(1);
    expect(built.diff.some((line) => line.startsWith('+'))).toBe(true);
  });

  it('does nothing — and asks no model — when the evidence did not change, unless forced', async () => {
    const { service, llm, db } = build();

    collect.mockResolvedValue([repoFact('me/a')]);
    await service.sync();
    await service.rebuild();

    expect(llm.refine).toHaveBeenCalledTimes(1);
    expect((await service.rebuild()).changed).toBe(false);
    expect(llm.refine).toHaveBeenCalledTimes(1);
    expect((await service.rebuild(true)).changed).toBe(true);
    expect(db.snapshots).toHaveLength(2);
  });

  it('takes the model’s refined level, its reason and a little more confidence', async () => {
    const refine = jest.fn(
      async (
        _m: string[],
        _d: unknown,
        counters: Array<{ skillId: string; level: number }>,
      ) => ({
        refinements: new Map(
          counters.map((c) => [
            c.skillId,
            { level: c.level + 1, why: 'видно по стеку' },
          ]),
        ),
        model: 'deepseek',
        status: 'уточнила deepseek',
      }),
    );
    const { service, db } = build({ llm: { refine } });

    collect.mockResolvedValue([repoFact('me/a')]);
    await service.sync();
    await service.rebuild();

    const backend = db.skills.get('technical.backend') as Record<
      string,
      number | string
    >;

    expect(backend.method).toBe('model:deepseek');
    expect(backend.note).toBe('видно по стеку');
    expect(backend.level).toBeGreaterThanOrEqual(2);
  });

  it('does not ask a model when it is switched off, and says so', async () => {
    const { service, settings, llm } = build();

    settings.llmEnabled = false;
    collect.mockResolvedValue([repoFact('me/a')]);
    await service.sync();

    const built = await service.rebuild();

    expect(llm.refine).not.toHaveBeenCalled();
    expect(built.status).toContain('модель выключена');
  });

  it('the owner’s level outranks the counters and the model, also for a skill with no evidence, and a change rebuilds', async () => {
    const { service, db, llm } = build();

    collect.mockResolvedValue([repoFact('me/a')]);
    await service.sync();
    await service.rebuild();

    db.overrides.push(
      { skillId: 'technical.backend', level: 2, note: 'только pet-проекты' },
      { skillId: 'technical.security', level: 3, note: null },
    );

    // The evidence did not move, the correction did: the profile is rebuilt without being forced.
    const built = await service.rebuild();

    expect(built.changed).toBe(true);
    expect(db.skills.get('technical.backend')).toMatchObject({
      level: 2,
      method: 'manual',
      note: 'только pet-проекты',
      confidence: 0.8,
    });
    expect(db.skills.get('technical.security')).toMatchObject({
      level: 3,
      method: 'manual',
      evidenceCount: 0,
    });
    expect(db.snapshots[db.snapshots.length - 1]).toMatchObject({
      skills: expect.arrayContaining([
        expect.objectContaining({ id: 'technical.security', level: 3 }),
      ]),
    });
    expect(llm.refine).toHaveBeenCalled();

    // Cleared: back to what is calculated, and the skill with no evidence is gone.
    db.overrides.length = 0;
    await service.rebuild();

    expect(db.skills.get('technical.backend')).toMatchObject({
      method: 'counters',
    });
    expect(db.skills.has('technical.security')).toBe(false);
  });

  it('keeps no skills when there is no evidence', async () => {
    const { service, db } = build();
    const built = await service.rebuild(true);

    expect(built.status).toBe('данных пока нет');
    expect(db.skills.size).toBe(0);
  });
});

describe('VectorProfileService.syncTick', () => {
  it('reads once a day, not before, and not without accounts', async () => {
    const { service, settings } = build();

    collect.mockResolvedValue([repoFact('me/a')]);
    settings.lastSyncAt = new Date();
    await service.syncTick();
    expect(collect).not.toHaveBeenCalled();

    settings.lastSyncAt = new Date(Date.now() - 25 * 3_600_000);
    await service.syncTick();
    expect(collect).toHaveBeenCalledTimes(1);

    settings.githubLogins = [];
    settings.lastSyncAt = null;
    await service.syncTick();
    expect(collect).toHaveBeenCalledTimes(1);
  });

  it('tells the owner once a day when no account could be read, with what to do', async () => {
    const { service, settings, notifier } = build();

    collect.mockRejectedValue(new Error('GitHub 502'));

    for (let i = 0; i < 2; i++) {
      settings.lastSyncAt = null;
      await service.syncTick();
    }

    expect(notifier.send).toHaveBeenCalledTimes(1);

    const text = (notifier.send.mock.calls[0] as unknown as [string])[0];

    expect(text).toContain('GitHub 502');
    expect(text).toContain('ЧТО СДЕЛАТЬ');
    expect(text).toContain('/vector_sync');
  });
});

describe('VectorProfileService commands', () => {
  it('/vector_github validates logins, accepts profile URLs, limits the count and shows the list', async () => {
    const { commands, settings } = build({ logins: [] });

    expect(await commands.dispatch('/vector_github', '')).toContain(
      'не заданы',
    );
    expect(await commands.dispatch('/vector_github', 'a b/c')).toContain(
      'Не похоже',
    );
    expect(await commands.dispatch('/vector_github', 'a b c d e f')).toContain(
      'Не больше',
    );
    expect(
      await commands.dispatch(
        '/vector_github',
        'https://github.com/ntlstl/ ntlstl, other',
      ),
    ).toContain('ntlstl, other');
    expect(settings.githubLogins).toEqual(['ntlstl', 'other']);
    expect(await commands.dispatch('/vector_github', '')).toContain(
      'ntlstl, other',
    );
  });

  it('removing an account deletes its evidence and rebuilds the profile', async () => {
    const { service, commands, db } = build({ logins: ['me', 'you'] });

    collect.mockImplementation(async (login: string) => [
      repoFact(`${login}/x`),
    ]);
    await service.sync();
    await service.rebuild();

    expect(db.evidence.some((row) => row.sourceKey === 'github:you')).toBe(
      true,
    );

    await commands.dispatch('/vector_github', 'me');

    expect(db.evidence.some((row) => row.sourceKey === 'github:you')).toBe(
      false,
    );
    expect(db.sources.has('github:you')).toBe(false);
    expect(db.snapshots.length).toBe(2);
  });

  it('/vector_sync needs an account, reads, builds and says what changed; /vector_profile shows it; /vector_llm switches the model', async () => {
    const empty = build({ logins: [] });

    expect(await empty.commands.dispatch('/vector_sync', '')).toContain(
      'Сначала задайте',
    );

    const { commands, settings } = build();

    collect.mockResolvedValue([repoFact('me/a')]);

    const synced = (await commands.dispatch('/vector_sync', '')) ?? '';

    expect(synced).toContain('✅ github:me: репозиториев 1');
    expect(synced).toContain('Что изменилось');
    expect(await commands.dispatch('/vector_profile', '')).toContain(
      'Серверная разработка',
    );
    expect(await commands.dispatch('/vector_llm', 'off')).toContain(
      'только по счётчикам',
    );
    expect(settings.llmEnabled).toBe(false);
    expect(await commands.dispatch('/vector_llm', '')).toContain('выключено');
  });

  it('registers its status section so /vector shows the sources', () => {
    const { vector } = build();

    expect(vector.addStatusSection).toHaveBeenCalled();
  });
});

describe('digestsOf', () => {
  it('lists languages and topics per skill without any repository name', () => {
    const digests = digestsOf(
      [
        {
          skillId: 'technical.backend',
          text: 'me/secret-client-app: TypeScript 80%; 500 КБ; последний коммит 2026-12-01',
        },
        {
          skillId: 'technical.backend',
          text: 'me/other: TypeScript 60%; 100 КБ; последний коммит 2026-11-01',
        },
        {
          skillId: 'technical.backend',
          text: 'me/third: тема nestjs; 100 КБ; последний коммит 2026-11-01',
        },
      ],
      [{ skillId: 'technical.backend', level: 3, evidenceCount: 3 }],
    );

    expect(digests).toHaveLength(1);
    expect(digests[0].languages).toEqual(['TypeScript']);
    expect(digests[0].topics).toEqual(['nestjs']);
    expect(JSON.stringify(digests)).not.toContain('secret-client-app');
    expect(JSON.stringify(digests)).not.toContain('me/');
  });

  it('skips a skill that is not in the taxonomy', () => {
    expect(
      digestsOf([], [{ skillId: 'x.y', level: 1, evidenceCount: 1 }]),
    ).toEqual([]);
  });
});

describe('digestsOf with interview answers', () => {
  const rows = [
    {
      skillId: 'sales.pipeline',
      sourceKey: 'interview',
      text: 'Вопрос: Сколько сделок? | Ответ: Три сделки, цикл 40 дней',
    },
    {
      skillId: 'technical.backend',
      sourceKey: 'github:me',
      text: 'me/a: TypeScript 80%; 500 КБ; последний коммит 2026-12-01',
    },
  ];
  const counters = [
    { skillId: 'sales.pipeline', level: 1, evidenceCount: 1 },
    { skillId: 'technical.backend', level: 2, evidenceCount: 1 },
  ];

  it('keeps the owner’s answers away from a model unless allowed, and never reads them as languages', () => {
    const [sales, backend] = digestsOf(rows, counters);

    expect(sales.answers).toEqual([]);
    expect(sales.languages).toEqual([]);
    expect(sales.maxStep).toBe(2);
    expect(backend.languages).toEqual(['TypeScript']);
    expect(backend.maxStep).toBe(1);
  });

  it('gives the answers (not the questions) when the owner allowed it', () => {
    const [sales] = digestsOf(rows, counters, true);

    expect(sales.answers).toEqual(['Три сделки, цикл 40 дней']);
    expect(JSON.stringify(sales)).not.toContain('Сколько сделок');
  });
});

describe('VectorProfileService answers to a model and rebuilds after an answer', () => {
  it('/vector_llm answers on|off switches the permission and says what it means', async () => {
    const { commands, settings } = build();

    expect(await commands.dispatch('/vector_llm', 'answers')).toContain(
      'запрещено',
    );
    expect(await commands.dispatch('/vector_llm', 'answers on')).toContain(
      'будет читать',
    );
    expect(settings.answersToModel).toBe(true);
    expect(await commands.dispatch('/vector_llm', 'answers off')).toContain(
      'не показываются',
    );
    expect(settings.answersToModel).toBe(false);
    expect(await commands.dispatch('/vector_llm', '')).toContain(
      'ваши ответы интервью',
    );
  });

  it('rebuildSoon rebuilds in the background and, when a read is running, once more after it', async () => {
    const { service, llm } = build();

    collect.mockResolvedValue([repoFact('me/a')]);
    await service.sync();
    service.rebuildSoon();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    expect(llm.refine).toHaveBeenCalledTimes(1);

    // a second call with nothing changed does the work of looking, and finds nothing to do
    service.rebuildSoon();
    await new Promise((resolve) => setImmediate(resolve));

    expect(llm.refine).toHaveBeenCalledTimes(1);
  });
});
