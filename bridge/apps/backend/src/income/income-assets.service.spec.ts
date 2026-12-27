import { BadGatewayException, NotFoundException } from '@nestjs/common';

import { IncomeAssetsService } from './income-assets.service';

function setup(
  logins = ['bmazurme'],
  existing: Array<Record<string, unknown>> = [],
) {
  const rows = [...existing];
  let nextId = 100;
  const repo = {
    find: jest.fn(async () => rows),
    findOneBy: jest.fn(
      async ({ id }: { id: number }) => rows.find((r) => r.id === id) ?? null,
    ),
    create: jest.fn((x: Record<string, unknown>) => ({ ...x })),
    save: jest.fn(
      async (x: Record<string, unknown> | Record<string, unknown>[]) => {
        const list = Array.isArray(x) ? x : [x];

        for (const item of list) {
          if (item.id === undefined) item.id = nextId++;
          const i = rows.findIndex((r) => r.id === item.id);

          if (i >= 0) rows[i] = item;
          else rows.push(item);
        }

        return x;
      },
    ),
    delete: jest.fn(async (id: number) => {
      const i = rows.findIndex((r) => r.id === id);

      if (i < 0) return { affected: 0 };
      rows.splice(i, 1);

      return { affected: 1 };
    }),
  };
  const income = { settings: jest.fn(async () => ({ githubLogins: logins })) };
  const service = new IncomeAssetsService(repo as never, income as never);

  return { service, rows };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const repoJson = (name: string) => ({
  name,
  html_url: `https://github.com/bmazurme/${name}`,
  description: `about ${name}`,
  fork: false,
  archived: false,
});

describe('IncomeAssetsService', () => {
  it('imports only repositories not in the catalog yet, and never touches what the owner rewrote', async () => {
    const { service, rows } = setup(
      ['bmazurme'],
      [
        {
          id: 1,
          name: 'pipe',
          url: 'https://github.com/bmazurme/pipe',
          description: 'my own words',
          source: 'github',
        },
      ],
    );
    const fetcher = jest.fn<Promise<Response>, [string]>(async () =>
      json([repoJson('pipe'), repoJson('ntlstl.time')]),
    );

    service.useFetcher(fetcher);

    expect(await service.importGithub()).toEqual([
      { login: 'bmazurme', added: 1, known: 1, error: null },
    ]);
    expect(fetcher.mock.calls[0][0]).toContain(
      '/users/bmazurme/repos?type=owner',
    );
    expect(rows.find((r) => r.name === 'pipe')?.description).toBe(
      'my own words',
    );
    expect(rows.find((r) => r.name === 'ntlstl.time')).toMatchObject({
      source: 'github',
      kind: 'project',
      status: 'active',
    });
  });

  it('reads each account on its own: one that fails is reported with its reason, the other is still imported', async () => {
    const { service } = setup(['ghost', 'bmazurme']);

    service.useFetcher(async (url) =>
      url.includes('/ghost/')
        ? json({ message: 'Not Found' }, 404)
        : json([repoJson('pipe')]),
    );

    expect(await service.importGithub()).toEqual([
      {
        login: 'ghost',
        added: 0,
        known: 0,
        error: 'На GitHub нет аккаунта «ghost»',
      },
      { login: 'bmazurme', added: 1, known: 0, error: null },
    ]);
  });

  it('says a rate limit is a rate limit, and a network failure is GitHub not answering', async () => {
    const { service } = setup();

    service.useFetcher(async () => json({}, 403));
    expect((await service.importGithub())[0].error).toContain(
      'частоту запросов',
    );

    service.useFetcher(async () => {
      throw new Error('fetch failed');
    });
    expect((await service.importGithub())[0].error).toBe(
      'GitHub не ответил: fetch failed',
    );
    expect(new BadGatewayException('x')).toBeInstanceOf(BadGatewayException);
  });

  it('adds, edits and removes by hand; an empty link is no link', async () => {
    const { service, rows } = setup();
    const added = await service.add({
      name: ' Proto 450 ',
      kind: 'product',
      url: '  ',
      description: 'принтер',
    });

    expect(added).toMatchObject({
      name: 'Proto 450',
      url: null,
      source: 'manual',
    });

    await service.update(added.id, { status: 'idea' });
    expect(rows[0].status).toBe('idea');

    await service.remove(added.id);
    await expect(service.remove(added.id)).rejects.toThrow(NotFoundException);
  });
});
