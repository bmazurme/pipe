import { IncomeGrantsService } from './income-grants.service';
import type { GrantSource } from './grants/grant-sources';

function setup(options: { enabled?: boolean } = {}) {
  const grants: Array<Record<string, unknown>> = [];
  const sources: Array<Record<string, unknown>> = [];
  let nextId = 1;
  const grantRepo = {
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) =>
      grants.filter((g) =>
        Object.entries(opts?.where ?? {}).every(([k, v]) => g[k] === v),
      ),
    ),
    findOneBy: jest.fn(
      async ({ id }: { id: number }) => grants.find((g) => g.id === id) ?? null,
    ),
    create: jest.fn((x: Record<string, unknown>) => ({ ...x })),
    save: jest.fn(async (x: Record<string, unknown>) => {
      if (x.id === undefined) x.id = nextId++;
      const i = grants.findIndex((g) => g.id === x.id);

      if (i >= 0) grants[i] = x;
      else grants.push(x);

      return x;
    }),
  };
  const sourceRepo = {
    find: jest.fn(async () => sources),
    findOneBy: jest.fn(
      async ({ key }: { key: string }) =>
        sources.find((s) => s.key === key) ?? null,
    ),
    create: jest.fn((x: Record<string, unknown>) => ({ ...x })),
    save: jest.fn(async (x: Record<string, unknown>) => {
      const i = sources.findIndex((s) => s.key === x.key);

      if (i >= 0) sources[i] = x;
      else sources.push(x);

      return x;
    }),
  };
  const income = {
    settings: jest.fn(async () => ({ enabled: options.enabled ?? true })),
  };
  const notifier = {
    send: jest.fn<Promise<boolean>, [string]>(async () => true),
  };
  const service = new IncomeGrantsService(
    grantRepo as never,
    sourceRepo as never,
    income as never,
    notifier as never,
  );

  // A test never reaches the real sites: no sources unless a test gives its own, and a fetcher that refuses.
  service.useSources([]);
  service.useFetcher(async () => {
    throw new Error('no network in tests');
  });

  return { service, grants, sources, notifier };
}

const item = (over: Record<string, unknown> = {}) => ({
  externalId: 'call:2027-01-03',
  title: 'NLnet: приём заявок до 3 января 2027 г.',
  url: 'https://nlnet.nl/propose/',
  summary: 'Фонды: Restack Fund.',
  status: 'January 3, 2027',
  isOpen: true,
  deadline: new Date('2027-01-03T00:00:00Z'),
  ...over,
});

const source = (key: string, read: GrantSource['read']): GrantSource => ({
  key,
  name: key.toUpperCase(),
  homepage: `https://${key}.example/`,
  read,
});
const NOW = new Date('2026-12-27T12:00:00Z');
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);

describe('IncomeGrantsService', () => {
  it('stores what a source shows and tells once what opened, with what to do', async () => {
    const { service, grants, notifier } = setup();
    const nlnet = source('nlnet', async () => [
      item(),
      item({
        externalId: 'closed',
        title: 'Старое',
        isOpen: false,
        deadline: null,
      }),
    ]);

    expect(await service.check([nlnet], NOW)).toEqual([
      { key: 'nlnet', ok: true, items: 2, opened: 1, error: null },
    ]);
    expect(grants.map((g) => [g.title, g.isOpen, g.deadline, g.mark])).toEqual([
      ['NLnet: приём заявок до 3 января 2027 г.', true, '2027-01-03', 'new'],
      ['Старое', false, null, 'new'],
    ]);
    expect(notifier.send.mock.calls[0][0]).toContain(
      '🎓 Доход · гранты: открыт приём (1)',
    );
    expect(notifier.send.mock.calls[0][0]).toContain('ЧТО СДЕЛАТЬ: решаете вы');

    await service.check([nlnet], hours(24));
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('tells again when a closed call opens; a hidden one is never told; the owner’s mark survives a read', async () => {
    const { service, grants, notifier } = setup();
    let open = false;
    const fasie = source('fasie', async () => [
      item({ externalId: 'start', title: 'ФАСИЕ — Старт-1', isOpen: open }),
    ]);

    await service.check([fasie], NOW);
    expect(notifier.send).not.toHaveBeenCalled();

    await service.mark(grants[0].id as number, 'interesting');
    open = true;
    await service.check([fasie], hours(24));
    expect(notifier.send).toHaveBeenCalledTimes(1);
    expect(grants[0].mark).toBe('interesting');

    await service.mark(grants[0].id as number, 'hidden');
    open = false;
    await service.check([fasie], hours(48));
    open = true;
    await service.check([fasie], hours(72));
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('a failing source costs only itself; after two silent days the owner is told once, and once when it is back', async () => {
    const { service, sources, notifier, grants } = setup();
    let down = true;
    const ngi = source('ngi', async () => {
      if (down)
        throw new Error('напрямую: fetch failed; через туннель: ответил 502');

      return [item({ externalId: 'ois' })];
    });
    const nlnet = source('nlnet', async () => [item()]);

    const first = await service.check([ngi, nlnet], NOW);

    expect(first.map((r) => [r.key, r.ok])).toEqual([
      ['ngi', false],
      ['nlnet', true],
    ]);
    expect(grants).toHaveLength(1);
    expect(sources.find((s) => s.key === 'ngi')).toMatchObject({
      lastError: 'напрямую: fetch failed; через туннель: ответил 502',
    });

    await service.check([ngi], hours(24));
    expect(
      notifier.send.mock.calls.filter((c) => c[0].includes('не читается')),
    ).toHaveLength(0);

    await service.check([ngi], hours(49));
    await service.check([ngi], hours(70));

    const downs = notifier.send.mock.calls.filter((c) =>
      c[0].includes('источник «NGI» не читается'),
    );

    expect(downs).toHaveLength(1);
    expect(downs[0][0]).toContain(
      'ЧТО СДЕЛАТЬ: 1) откройте https://ngi.example/',
    );

    down = false;
    await service.check([ngi], hours(80));
    expect(
      notifier.send.mock.calls.some((c) =>
        c[0].includes('«NGI» снова читается'),
      ),
    ).toBe(true);
  });

  it('a page with nothing on it is a broken source, not «no grants»', async () => {
    const { service } = setup();

    expect(await service.check([source('fasie', async () => [])], NOW)).toEqual(
      [
        {
          key: 'fasie',
          ok: false,
          items: 0,
          opened: 0,
          error: 'на странице ничего не найдено (сайт мог поменять вёрстку)',
        },
      ],
    );
  });

  it('reminds of an «interesting» open call a week and a day before its deadline, each once', async () => {
    const { service, grants, notifier } = setup();

    const nlnet = source('nlnet', async () => [
      item({ deadline: new Date('2027-01-10T00:00:00Z') }),
    ]);

    service.useSources([nlnet]);
    await service.check([nlnet], NOW);
    await service.mark(grants[0].id as number, 'interesting');
    notifier.send.mockClear();

    const at = (iso: string) => service.tick(new Date(iso));
    // The sources are read again by tick only after 20 h; reminders are checked every tick.
    await at('2026-12-30T12:00:00Z');
    expect(notifier.send).not.toHaveBeenCalled();

    await at('2027-01-03T12:00:00Z');
    await at('2027-01-03T13:00:00Z');
    await at('2027-01-09T12:00:00Z');
    await at('2027-01-09T13:00:00Z');

    const reminders = notifier.send.mock.calls
      .map((c) => c[0])
      .filter((t) => t.startsWith('⏰'));

    expect(reminders).toHaveLength(2);
    expect(reminders[0]).toContain('через 7 дн.');
    expect(reminders[1]).toContain('завтра');
  });

  it('does nothing on schedule while the module is switched off', async () => {
    const { service, notifier } = setup({ enabled: false });
    const read = jest.fn(async () => [item()]);

    service.useSources([source('nlnet', read)]);
    await service.tick(NOW);
    expect(read).not.toHaveBeenCalled();
    expect(notifier.send).not.toHaveBeenCalled();
  });
});
