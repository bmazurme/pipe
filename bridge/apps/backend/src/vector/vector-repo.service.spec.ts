import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
} from '../loop/telegram-callbacks';
import { VectorRepoService } from './vector-repo.service';

const TOKEN_1 = 'ghp_FIRSTFIRSTFIRSTFIRST111111';
const TOKEN_2 = 'ghp_SECONDSECONDSECOND2222222';

const json = (status: number, body: unknown, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers });

const created = (name: string, over: Record<string, unknown> = {}) => ({
  full_name: `ntlstl/${name}`,
  html_url: `https://github.com/ntlstl/${name}`,
  default_branch: 'main',
  private: true,
  ...over,
});

type Row = Record<string, any>;

function build(
  over: {
    secrets?: Record<string, string>;
    settings?: Record<string, unknown>;
    practice?: boolean;
    lab?: 'ok' | 'none' | 'project-fails' | 'read-only' | 'run-fails';
    owner?: number | null;
  } = {},
) {
  const settings = {
    id: 1,
    chatId: '555',
    newReposPrivate: true,
    githubLogins: ['ntlstl'],
    ...over.settings,
  };
  const db = {
    proposals: [] as Row[],
    items: [
      {
        id: 40,
        kind: over.practice === false ? 'article' : 'practice',
        skillId: 'technical.backend',
        title: 'Практика: сервис очередей',
      },
    ] as Row[],
    seq: 0,
    sent: [] as Array<{ text: string; keyboard?: unknown }>,
  };
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([key, value]) => {
      const allowed = (value as { value?: unknown[] } | null)?.value;

      return Array.isArray(allowed)
        ? allowed.includes(row[key])
        : row[key] === value;
    });
  const proposals = {
    create: (data: Row) => ({
      createdAt: new Date('2026-12-21T08:00:00Z'),
      confirmedAt: null,
      method: null,
      repoFullName: null,
      url: null,
      labProjectId: null,
      labRunId: null,
      error: null,
      ...data,
    }),
    save: jest.fn(async (row: Row) => {
      const saved = { id: ++db.seq, ...row };

      db.proposals.push(saved);

      return saved;
    }),
    findOne: jest.fn(
      async ({ where }: { where: Row }) =>
        db.proposals.filter((r) => matches(r, where)).slice(-1)[0] ?? null,
    ),
    find: jest.fn(async () => [...db.proposals].reverse()),
    update: jest.fn(async (where: Row, set: Row) => {
      const rows = db.proposals.filter((r) => matches(r, where));

      rows.forEach((r) => Object.assign(r, set));

      return { affected: rows.length };
    }),
  };
  const items = {
    findOne: jest.fn(
      async ({ where }: { where: Row }) =>
        db.items.find((r) => matches(r, where)) ?? null,
    ),
  };
  const github: string[] = [];
  const tokensSeen: string[] = [];
  const secrets = {
    findValueByName: jest.fn(
      async (_id: number, name: string) => over.secrets?.[name] ?? null,
    ),
  };
  const labProjects = {
    create: jest.fn(async (_id: number, input: Row) => {
      if (over.lab === 'project-fails')
        throw new Error('Токен не читает репозиторий');

      return { id: 90, canWrite: over.lab !== 'read-only', ...input };
    }),
  };
  const labRuns = {
    start: jest.fn(async (_id: number, input: Row) => {
      if (over.lab === 'run-fails') throw new Error('нет свободного воркера');

      return { id: 123, ...input };
    }),
  };
  const telegram = {
    chatId: () => null,
    request: jest.fn(async (_m: string, body: Row) => {
      db.sent.push({
        text: body.text,
        keyboard: body.reply_markup?.inline_keyboard,
      });

      return { ok: true };
    }),
  };
  const callbacks = new TelegramCallbackRegistry();
  const commands = new TelegramCommandRegistry();
  const service = new VectorRepoService(
    { settings: jest.fn(async () => settings) } as any,
    telegram as any,
    proposals as any,
    items as any,
    secrets as any,
    { ownerId: async () => (over.owner === undefined ? 1 : over.owner) } as any,
    over.lab === 'none' ? undefined : (labProjects as any),
    over.lab === 'none' ? undefined : (labRuns as any),
    commands,
    callbacks,
  );

  service.labDelayMs = 0;
  service.onModuleInit();

  // A scripted GitHub: what POST /user/repos answers is given per call.
  const script = {
    create: [] as Array<(init: RequestInit) => Response>,
    user: json(200, { login: 'ntlstl' }) as Response | (() => Response),
    repos: {} as Record<string, () => Response>,
  };

  service.fetcher = jest.fn(async (url: string, init: RequestInit) => {
    github.push(`${init.method ?? 'GET'} ${url}`);
    tokensSeen.push(String((init.headers as Row).Authorization));

    if (url.endsWith('/user/repos')) {
      const next = script.create.shift();

      if (!next) throw new Error('no scripted answer');

      return next(init);
    }

    if (url.endsWith('/user'))
      return typeof script.user === 'function'
        ? script.user()
        : script.user.clone();

    const repo = Object.entries(script.repos).find(([key]) =>
      url.endsWith(key),
    );

    return repo ? repo[1]() : json(404, {});
  }) as any;

  return {
    service,
    db,
    github,
    tokensSeen,
    script,
    labProjects,
    labRuns,
    telegram,
    callbacks,
    commands,
    secrets,
  };
}

const cmd = (h: ReturnType<typeof build>, line: string) => {
  const [command, ...rest] = line.split(' ');

  return h.commands.dispatch(command, rest.join(' '));
};

const both = { VECTOR_GITHUB_TOKEN: TOKEN_1, VECTOR_GITHUB_TOKEN_2: TOKEN_2 };
const lastText = (h: ReturnType<typeof build>) =>
  h.db.sent[h.db.sent.length - 1]?.text ?? '';

describe('VectorRepoService: asking', () => {
  it('asks for confirmation and makes nothing', async () => {
    const h = build({ secrets: both });

    expect(await h.callbacks.dispatch('vrp:ask:40')).toBe(
      'Спросил подтверждение',
    );
    expect(h.db.proposals).toHaveLength(1);
    expect(h.db.proposals[0]).toMatchObject({
      status: 'proposed',
      skillId: 'technical.backend',
      isPrivate: true,
    });
    expect(h.github).toEqual([]);
    expect(lastText(h)).toContain('ПРИВАТНЫЙ');
    expect(JSON.stringify(h.db.sent[0].keyboard)).toContain(
      `vrp:yes:${h.db.proposals[0].id}`,
    );
  });

  it('a second press of 🛠 reuses the proposal instead of making another', async () => {
    const h = build({ secrets: both });

    await h.callbacks.dispatch('vrp:ask:40');
    await h.callbacks.dispatch('vrp:ask:40');

    expect(h.db.proposals).toHaveLength(1);
    expect(h.db.sent).toHaveLength(2);
  });

  it('only a practice item can ask', async () => {
    const h = build({ practice: false });

    expect(await h.callbacks.dispatch('vrp:ask:40')).toBe(
      'Это не пункт «практика»',
    );
    expect(h.db.proposals).toHaveLength(0);
  });

  it('answers a repository that is already made instead of asking again', async () => {
    const h = build({ secrets: both });

    await h.callbacks.dispatch('vrp:ask:40');
    h.script.create.push(() => json(201, created('vector-backend-2612')));
    await h.callbacks.dispatch(`vrp:yes:${h.db.proposals[0].id}`);

    expect(await h.callbacks.dispatch('vrp:ask:40')).toMatch(
      /^Уже создан: https:\/\/github\.com\/ntlstl\//,
    );
  });

  it('a button it does not know gets a plain answer', async () => {
    const h = build();

    expect(await h.callbacks.dispatch('vrp:oops')).toBe('Не понял кнопку');
  });
});

describe('VectorRepoService: making', () => {
  const ask = async (h: ReturnType<typeof build>) => {
    await h.callbacks.dispatch('vrp:ask:40');

    return h.db.proposals[0].id as number;
  };

  it('creates it with the first token, connects it to Lab and starts the first task', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.script.create.push((init) => {
      expect(JSON.parse(String(init.body))).toMatchObject({
        private: true,
        auto_init: true,
        name: h.db.proposals[0].name,
      });

      return json(201, created(h.db.proposals[0].name));
    });

    expect(await h.callbacks.dispatch(`vrp:yes:${id}`)).toBe('Принято');
    expect(h.db.proposals[0]).toMatchObject({
      status: 'created',
      method: 'api',
      repoFullName: `ntlstl/${h.db.proposals[0].name}`,
      labProjectId: 90,
      labRunId: 123,
    });
    expect(h.tokensSeen).toEqual([`Bearer ${TOKEN_1}`]);
    expect(h.labProjects.create).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        repo: `ntlstl/${h.db.proposals[0].name}`,
        token: TOKEN_1,
        baseBranch: 'main',
      }),
    );
    expect(h.labRuns.start).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        projectId: 90,
        model: 'auto',
        task: expect.stringContaining('README.md'),
      }),
    );
    expect(lastText(h)).toContain('репозиторий создан');
    expect(lastText(h)).toContain('первая задача запущена');
  });

  it('turns private off only when the owner did', async () => {
    const h = build({ secrets: both, settings: { newReposPrivate: false } });
    const id = await ask(h);

    h.script.create.push((init) => {
      expect(JSON.parse(String(init.body)).private).toBe(false);

      return json(201, created('x', { private: false }));
    });
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.db.proposals[0].status).toBe('created');
  });

  it('the pool: a refused first token is replaced by the second', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.script.create.push(() => json(401, { message: 'Bad credentials' }));
    h.script.create.push(() => json(201, created(h.db.proposals[0].name)));
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.db.proposals[0].status).toBe('created');
    expect(h.tokensSeen).toEqual([`Bearer ${TOKEN_1}`, `Bearer ${TOKEN_2}`]);
  });

  it('the pool: a token without the right, then a network error — the owner gets the commands, with both reasons and no token', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.script.create.push(() => json(404, { message: 'Not Found' }));
    h.script.create.push(() => json(502, {}));
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.db.proposals[0]).toMatchObject({
      status: 'manual',
      method: 'manual',
    });
    expect(lastText(h)).toContain('ЧТО СДЕЛАТЬ');
    expect(lastText(h)).toContain('gh repo create ntlstl/');
    expect(lastText(h)).toContain('токен 1');
    expect(lastText(h)).toContain('токен 2');
    expect(h.labProjects.create).not.toHaveBeenCalled();

    for (const text of h.db.sent) expect(text.text).not.toContain('ghp_');
  });

  it('without any token it does not call GitHub for the repository and says so', async () => {
    const h = build({ secrets: {} });
    const id = await ask(h);

    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.github.filter((line) => line.includes('/user/repos'))).toEqual([]);
    expect(h.db.proposals[0].status).toBe('manual');
    expect(lastText(h)).toContain('нет токена VECTOR_GITHUB_TOKEN');
    expect(lastText(h)).toContain('gh repo create ntlstl/');
  });

  it('a manual proposal can be confirmed again once a token is in place', async () => {
    const h = build({ secrets: {} });
    const id = await ask(h);

    await h.callbacks.dispatch(`vrp:yes:${id}`);
    h.secrets.findValueByName.mockImplementation(
      async (_i: number, name: string) =>
        name === 'VECTOR_GITHUB_TOKEN' ? TOKEN_1 : null,
    );
    h.script.create.push(() => json(201, created(h.db.proposals[0].name)));
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.db.proposals[0].status).toBe('created');
  });

  it('a second press while it is being made, or after, makes nothing more', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.script.create.push(() => json(201, created(h.db.proposals[0].name)));
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(await h.callbacks.dispatch(`vrp:yes:${id}`)).toMatch(/^Уже создан/);

    h.db.proposals[0].status = 'creating';

    expect(await h.callbacks.dispatch(`vrp:yes:${id}`)).toBe('Уже создаётся');
    expect(h.github.filter((line) => line.startsWith('POST')).length).toBe(1);
  });

  it('a taken name is a different thing from a bad token: no second token is tried, the owner is told to rename', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.script.create.push(() =>
      json(422, {
        message: 'Repository creation failed.',
        errors: [{ message: 'name already exists on this account' }],
      }),
    );
    // The existing repository is older than the proposal: somebody else's, left alone.
    h.script.repos[`/repos/ntlstl/${h.db.proposals[0].name}`] = () =>
      json(200, {
        ...created(h.db.proposals[0].name),
        created_at: '2020-01-01T00:00:00Z',
      });
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.db.proposals[0].status).toBe('failed');
    expect(h.tokensSeen.filter((t) => t.includes('SECOND'))).toEqual([]);
    expect(lastText(h)).toContain(`/vector_repo_name ${id}`);
  });

  it('a press that died after GitHub made the repository adopts it: private, made after the proposal', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.script.create.push(() =>
      json(422, {
        message: 'x',
        errors: [{ message: 'name already exists on this account' }],
      }),
    );
    h.script.repos[`/repos/ntlstl/${h.db.proposals[0].name}`] = () =>
      json(200, {
        ...created(h.db.proposals[0].name),
        created_at: '2026-12-21T08:05:00Z',
      });
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.db.proposals[0]).toMatchObject({
      status: 'created',
      labProjectId: 90,
    });
  });

  it('a public repository of the same name is never adopted for a private proposal', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.script.create.push(() =>
      json(422, {
        message: 'x',
        errors: [{ message: 'name already exists on this account' }],
      }),
    );
    h.script.repos[`/repos/ntlstl/${h.db.proposals[0].name}`] = () =>
      json(200, {
        ...created(h.db.proposals[0].name, { private: false }),
        created_at: '2026-12-21T08:05:00Z',
      });
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.db.proposals[0].status).toBe('failed');
  });

  it('a name GitHub does not accept stops there with the way to rename', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.script.create.push(() =>
      json(422, {
        message: 'Validation Failed',
        errors: [{ message: 'name is too long' }],
      }),
    );
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.db.proposals[0].status).toBe('failed');
    expect(lastText(h)).toContain('/vector_repo_name');
  });

  it('whatever blows up inside, the press is not left hanging in «creating» and the owner is told', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.secrets.findValueByName.mockRejectedValue(new Error('db down'));
    h.script.create.push(() => json(201, created('x')));
    // Unreadable secrets are a missing token, not a crash: the way of the pool ends with the commands.
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(['manual', 'failed']).toContain(h.db.proposals[0].status);
    expect(h.db.proposals[0].status).not.toBe('creating');
  });

  it('an unexpected error ends in «failed» with a message that says what to do', async () => {
    const h = build({ secrets: both });
    const id = await ask(h);

    h.script.create.push(() => {
      throw new Error('boom');
    });
    // createGithubRepo turns a throwing fetch into a network failure; an error of our own is made by a bad name
    h.db.proposals[0].name = '-bad';
    await h.callbacks.dispatch(`vrp:yes:${id}`);

    expect(h.db.proposals[0].status).toBe('failed');
    expect(lastText(h)).toContain('ЧТО СДЕЛАТЬ');
  });
});

describe('VectorRepoService: Lab after the repository exists', () => {
  const run = async (
    lab: 'ok' | 'none' | 'project-fails' | 'read-only' | 'run-fails',
  ) => {
    const h = build({ secrets: both, lab });

    await h.callbacks.dispatch('vrp:ask:40');
    h.script.create.push(() => json(201, created(h.db.proposals[0].name)));
    await h.callbacks.dispatch(`vrp:yes:${h.db.proposals[0].id}`);

    return h;
  };

  it('a project that Lab refuses does not undo the repository, and the owner is told what to do', async () => {
    const h = await run('project-fails');

    expect(h.db.proposals[0].status).toBe('created');
    expect(lastText(h)).toContain('Lab: проект не подключился');
    expect(lastText(h)).toContain('ЧТО СДЕЛАТЬ');
    expect(h.labRuns.start).not.toHaveBeenCalled();
  });

  it('a token that cannot write: the project is connected, the task is not started', async () => {
    const h = await run('read-only');

    expect(h.db.proposals[0].labProjectId).toBe(90);
    expect(h.labRuns.start).not.toHaveBeenCalled();
    expect(lastText(h)).toContain('не может писать');
  });

  it('a task that cannot start leaves the project connected and says so', async () => {
    const h = await run('run-fails');

    expect(h.db.proposals[0]).toMatchObject({
      status: 'created',
      labProjectId: 90,
      labRunId: null,
    });
    expect(lastText(h)).toContain('первая задача не запустилась');
  });

  it('without Lab in this installation the repository is still made', async () => {
    const h = await run('none');

    expect(h.db.proposals[0].status).toBe('created');
    expect(lastText(h)).toContain('Lab здесь недоступен');
  });
});

describe('VectorRepoService: dismissing, renaming, listing', () => {
  it('«Не нужно» closes the proposal, and a closed one cannot be made', async () => {
    const h = build({ secrets: both });

    await h.callbacks.dispatch('vrp:ask:40');

    const id = h.db.proposals[0].id;

    expect(await h.callbacks.dispatch(`vrp:no:${id}`)).toBe(
      'Хорошо, не создаю',
    );
    expect(await h.callbacks.dispatch(`vrp:yes:${id}`)).toBe(
      'Это предложение закрыто',
    );
    expect(h.github).toEqual([]);
  });

  it('a new press of 🛠 after «Не нужно» proposes afresh', async () => {
    const h = build({ secrets: both });

    await h.callbacks.dispatch('vrp:ask:40');
    await h.callbacks.dispatch(`vrp:no:${h.db.proposals[0].id}`);
    await h.callbacks.dispatch('vrp:ask:40');

    expect(h.db.proposals).toHaveLength(2);
  });

  it('renames a proposal to a valid name only', async () => {
    const h = build({ secrets: both });

    await h.callbacks.dispatch('vrp:ask:40');

    const id = h.db.proposals[0].id;

    expect(await cmd(h, `/vector_repo_name ${id} my-queue`)).toContain(
      'Имя изменено на my-queue',
    );
    expect(h.db.proposals[0].name).toBe('my-queue');
    expect(await cmd(h, `/vector_repo_name ${id} --private`)).toContain(
      'Имя не годится',
    );
    expect(await cmd(h, `/vector_repo_name ${id} a/b`)).toContain(
      'Имя не годится',
    );
    expect(await cmd(h, '/vector_repo_name')).toContain('Формат');
    expect(h.db.proposals[0].name).toBe('my-queue');
  });

  it('lists what was proposed', async () => {
    const h = build({ secrets: both });

    expect(await cmd(h, '/vector_repo')).toContain('пока не предлагалось');

    await h.callbacks.dispatch('vrp:ask:40');

    expect(await cmd(h, '/vector_repo')).toContain('ждёт вашего решения');
  });
});
