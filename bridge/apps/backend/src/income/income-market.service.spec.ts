import { IncomeMarketService } from './income-market.service';
import type { MarketSource } from './market/market-sources';

function setup(settingsOver: Record<string, unknown> = {}) {
  const jobs: Array<Record<string, unknown>> = [];
  const sources: Array<Record<string, unknown>> = [];
  const settings: Record<string, unknown> = {
    id: 1,
    enabled: true,
    timezone: 'Europe/Moscow',
    ideasWeekday: 1,
    digestHour: 10,
    lastMarketDate: null,
    ...settingsOver,
  };
  const jobRepo = {
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      const where = opts?.where ?? {};

      return jobs.filter(
        (j) => where.source === undefined || j.source === where.source,
      );
    }),
    create: jest.fn((x: Record<string, unknown>) => ({ ...x })),
    save: jest.fn(async (list: Array<Record<string, unknown>>) => {
      jobs.push(...list);

      return list;
    }),
    delete: jest.fn(async () => ({ affected: 0 })),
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
  const settingsRepo = {
    update: jest.fn(async (_w: unknown, patch: Record<string, unknown>) =>
      Object.assign(settings, patch),
    ),
  };
  const income = { settings: jest.fn(async () => settings) };
  const profiles = { profileText: jest.fn(async () => 'TypeScript') };
  const notifier = {
    send: jest.fn<Promise<boolean>, [string]>(async () => true),
  };
  const service = new IncomeMarketService(
    jobRepo as never,
    sourceRepo as never,
    settingsRepo as never,
    income as never,
    profiles as never,
    notifier as never,
  );

  service.useSources([], async () => {
    throw new Error('no network in tests');
  });

  return { service, jobs, sources, notifier, settings, settingsRepo };
}

const board = (key: string, read: MarketSource['read']): MarketSource => ({
  key,
  name: key.toUpperCase(),
  homepage: `https://${key}.example/`,
  read,
});
const NOW = new Date('2026-12-28T08:00:00Z'); // Monday 11:00 in Moscow
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);

describe('IncomeMarketService', () => {
  it('keeps only new postings (id, terms, worldwide), each counted once on the day first seen', async () => {
    const { service, jobs } = setup();
    const read = jest.fn(async () => [
      { id: '1', terms: ['typescript'], worldwide: true },
      { id: '2', terms: [], worldwide: false },
      { id: '1', terms: ['typescript'], worldwide: true },
    ]);
    const remotive = board('remotive', read);

    expect(await service.check([remotive], NOW)).toEqual([
      { key: 'remotive', ok: true, seen: 3, added: 2, error: null },
    ]);
    expect(await service.check([remotive], hours(24))).toEqual([
      { key: 'remotive', ok: true, seen: 3, added: 0, error: null },
    ]);
    expect(jobs).toEqual([
      {
        source: 'remotive',
        jobId: '1',
        firstSeenAt: NOW,
        terms: ['typescript'],
        worldwide: true,
      },
      {
        source: 'remotive',
        jobId: '2',
        firstSeenAt: NOW,
        terms: [],
        worldwide: false,
      },
    ]);
  });

  it('a failing board costs only itself; silent 48 h — told once, and once when it is back', async () => {
    const { service, notifier, sources } = setup();
    let down = true;
    const himalayas = board('himalayas', async () => {
      if (down) throw new Error('напрямую: ответил 503');

      return [{ id: 'x', terms: [], worldwide: true }];
    });
    const remoteok = board('remoteok', async () => [
      { id: 'y', terms: ['devops'], worldwide: false },
    ]);

    expect(
      (await service.check([himalayas, remoteok], NOW)).map((r) => [
        r.key,
        r.ok,
      ]),
    ).toEqual([
      ['himalayas', false],
      ['remoteok', true],
    ]);
    expect(sources.find((s) => s.key === 'market:himalayas')?.lastError).toBe(
      'напрямую: ответил 503',
    );

    await service.check([himalayas], hours(49));
    await service.check([himalayas], hours(60));
    expect(
      notifier.send.mock.calls.filter((c) =>
        c[0].includes('«HIMALAYAS» не читается'),
      ),
    ).toHaveLength(1);
    expect(notifier.send.mock.calls[0][0]).toContain('ЧТО СДЕЛАТЬ');

    down = false;
    await service.check([himalayas], hours(70));
    expect(
      notifier.send.mock.calls.some((c) =>
        c[0].includes('«HIMALAYAS» снова читается'),
      ),
    ).toBe(true);
  });

  it('an empty list is a broken board, not «no postings»', async () => {
    const { service } = setup();

    expect(
      (await service.check([board('remotive', async () => [])], NOW))[0].error,
    ).toBe('пустой список вакансий (сайт мог поменять API)');
  });

  it('reads due boards on schedule and sends the weekly message on the ideas’ day once', async () => {
    const { service, notifier, settings } = setup();
    const read = jest.fn(async () => [
      { id: '1', terms: ['typescript'], worldwide: true },
    ]);

    service.useSources([board('remotive', read)], async () => '');
    await service.tick(NOW);
    await service.tick(hours(1));

    expect(read).toHaveBeenCalledTimes(1);
    expect(settings.lastMarketDate).toBe('2026-12-28');
    expect(
      notifier.send.mock.calls.filter((c) => c[0].startsWith('📈')),
    ).toHaveLength(1);
  });

  it('does nothing while the module is off; the prompt gets nothing when there is too little data', async () => {
    const { service, notifier } = setup({ enabled: false });
    const read = jest.fn(async () => []);

    service.useSources([board('remotive', read)], async () => '');
    await service.tick(NOW);

    expect(read).not.toHaveBeenCalled();
    expect(notifier.send).not.toHaveBeenCalled();
    expect(await service.forPrompt()).toBe('');
  });
});
