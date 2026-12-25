import type { ConfigService } from '@nestjs/config';

import { PoolAuditService } from './pool-audit.service';
import { markerKey } from './pool-audit';

const NOW = new Date('2026-12-18T10:00:00Z');
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000);

const repo = <T>(rows: T[] | Error) => ({
  find: jest.fn(async () => {
    if (rows instanceof Error) throw rows;

    return rows;
  }),
  upsert: jest.fn<Promise<void>, [{ key: string; at: Date }, string[]]>(
    async () => undefined,
  ),
});

interface Setup {
  claude?: unknown[] | Error;
  codex?: unknown[];
  providers?: unknown[];
  workers?: unknown[];
  vpn?: unknown[];
  cloud?: unknown[];
  markers?: unknown[];
  boards?: Map<string, Date>;
  telegram?: boolean;
  fallback?: { name: string; target: string }[];
  env?: Record<string, string>;
  sent?: boolean;
}

const make = (setup: Setup = {}) => {
  const markers = repo(setup.markers ?? []);
  const notifier = { send: jest.fn(async () => setup.sent ?? true) };
  const service = new PoolAuditService(
    repo(setup.claude ?? []) as never,
    repo(setup.codex ?? []) as never,
    repo(setup.providers ?? []) as never,
    repo(setup.workers ?? []) as never,
    repo(setup.vpn ?? []) as never,
    repo(setup.cloud ?? []) as never,
    markers as never,
    notifier as never,
    { isConfigured: () => setup.telegram ?? true } as never,
    { lastSeen: async () => setup.boards ?? new Map() } as never,
    { channels: () => setup.fallback ?? [] } as never,
    { get: (key: string) => setup.env?.[key] } as unknown as ConfigService,
  );

  return { service, markers, notifier };
};

const token = (name: string, failed = false) => ({
  name,
  authFailedAt: failed ? NOW : null,
});
const worker = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  keyHash: 'h',
  enabled: true,
  lastSeenAt: minutesAgo(0),
  ...over,
});
const byId = (
  view: Awaited<ReturnType<PoolAuditService['view']>>,
  id: string,
) => view.pools.find((pool) => pool.id === id)!;

describe('PoolAuditService.view', () => {
  it('takes a key the provider refuses, or one with no money, out of its pool — but not one a worker merely could not reach', async () => {
    const { service } = make({
      providers: [
        {
          provider: 'qwen',
          name: 'dead',
          probeStatus: 'auth',
          probeNote: '401',
        },
        {
          provider: 'qwen',
          name: 'broke',
          probeStatus: 'quota',
          probeNote: null,
        },
        {
          provider: 'qwen',
          name: 'fine',
          probeStatus: 'ok',
          probeNote: null,
        },
        {
          provider: 'deepseek',
          name: 'a',
          probeStatus: 'unreachable',
          probeNote: 'таймаут',
        },
        { provider: 'deepseek', name: 'b', probeStatus: null, probeNote: null },
      ],
    });
    const view = await service.view(NOW);

    expect(byId(view, 'keys-qwen')).toMatchObject({
      status: 'single',
      total: 3,
      usable: 1,
    });
    expect(
      byId(view, 'keys-qwen').members.map((member) => member.note),
    ).toEqual([
      'провайдер не принимает ключ (401)',
      'на ключе закончились деньги или лимит',
      undefined,
    ]);
    expect(byId(view, 'keys-deepseek')).toMatchObject({
      status: 'ok',
      usable: 2,
    });
  });

  it('counts the members that can take work, per pool', async () => {
    const { service } = make({
      claude: [token('personal'), token('team'), token('old', true)],
      codex: [token('chatgpt')],
      providers: [
        { provider: 'deepseek', name: 'main' },
        { provider: 'deepseek', name: 'spare' },
      ],
      workers: [
        worker('vm'),
        worker('white', { lastSeenAt: minutesAgo(10) }),
        worker('paused', { enabled: false }),
        worker('new', { keyHash: null }),
        worker('vm-chat', { jobsEnabled: false }),
      ],
      vpn: [
        { name: 'a', isActive: true, standby: false },
        { name: 'b', isActive: false, standby: true },
        { name: 'c', isActive: false, standby: false },
      ],
      cloud: [{ reportedAt: minutesAgo(2) }],
      boards: new Map([['ubuntu-white', minutesAgo(1)]]),
      fallback: [{ name: 'webhook', target: 'ntfy.example' }],
    });
    const view = await service.view(NOW);

    expect(byId(view, 'claude-tokens')).toMatchObject({
      status: 'ok',
      total: 3,
      usable: 2,
    });
    expect(byId(view, 'codex-signins')).toMatchObject({ status: 'single' });
    expect(byId(view, 'keys-deepseek')).toMatchObject({
      status: 'ok',
      usable: 2,
    });
    expect(byId(view, 'keys-qwen').status).toBe('unused');
    expect(byId(view, 'workers')).toMatchObject({
      status: 'single',
      total: 5,
      usable: 1,
    });
    expect(
      byId(view, 'workers')
        .members.map((member) => member.note)
        .filter(Boolean),
    ).toEqual([
      'не выходит на связь',
      'приостановлен',
      'ещё не подключён',
      'только чат',
    ]);
    expect(byId(view, 'vpn')).toMatchObject({ status: 'ok', total: 2 });
    expect(byId(view, 'sites')).toMatchObject({ status: 'ok', usable: 2 });
    expect(byId(view, 'alert-channels')).toMatchObject({
      status: 'ok',
      usable: 2,
    });
    expect(byId(view, 'models')).toMatchObject({ status: 'ok', total: 3 });
    expect(view.verdict).toBe('warn');
  });

  it('says a site is down when its agents have gone quiet, and a pool it could not read is unknown, not fine', async () => {
    const { service } = make({
      claude: new Error('db down'),
      cloud: [{ reportedAt: minutesAgo(60) }],
      boards: new Map([['ubuntu-white', minutesAgo(1)]]),
    });
    const view = await service.view(NOW);

    expect(byId(view, 'sites')).toMatchObject({ status: 'single', usable: 1 });
    expect(byId(view, 'sites').members[0]).toMatchObject({
      name: 'облачная VM',
      usable: false,
      note: 'агент давно не отчитывался',
    });
    expect(byId(view, 'claude-tokens').status).toBe('unknown');
    expect(byId(view, 'models').status).toBe('unknown');
  });

  it('finds a single Telegram with no second channel, and an empty site list', async () => {
    const { service } = make();
    const view = await service.view(NOW);

    expect(byId(view, 'alert-channels')).toMatchObject({
      status: 'single',
      total: 1,
    });
    expect(byId(view, 'sites')).toMatchObject({ status: 'empty', usable: 0 });
    expect(byId(view, 'workers').status).toBe('empty');
    expect(view.verdict).toBe('bad');
  });
});

describe('PoolAuditService.sweep', () => {
  const healthy: Setup = {
    claude: [token('a'), token('b')],
    providers: [
      { provider: 'deepseek', name: 'k' },
      { provider: 'deepseek', name: 'k2' },
    ],
    workers: [worker('w1'), worker('w2')],
    cloud: [{ reportedAt: minutesAgo(1) }],
    boards: new Map([['ubuntu-white', minutesAgo(1)]]),
    fallback: [{ name: 'webhook', target: 'ntfy.example' }],
  };

  it('says nothing when every pool has two usable members', async () => {
    const { service, notifier } = make(healthy);

    await expect(service.sweep(NOW)).resolves.toBe(0);
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('says every due problem in one message with the steps, and marks what it said', async () => {
    const { service, notifier, markers } = make({
      ...healthy,
      workers: [worker('w1')],
      fallback: [],
    });

    await expect(service.sweep(NOW)).resolves.toBe(2);
    expect(notifier.send).toHaveBeenCalledTimes(1);

    const [text, options] = notifier.send.mock.calls[0] as unknown as [
      string,
      { urgent: boolean },
    ];

    expect(text).toContain('Воркеры — годный вариант один');
    expect(text).toContain('Каналы оповещения — годный вариант один');
    expect(text).toContain('ЧТО СДЕЛАТЬ:');
    expect(options.urgent).toBe(false);
    expect(markers.upsert.mock.calls.map((call) => call[0].key).sort()).toEqual(
      ['pool-audit:alert-channels:single', 'pool-audit:workers:single'],
    );
  });

  it('is urgent for an empty pool, and quiet again until the marker is old enough', async () => {
    const empty = make({ ...healthy, workers: [] });

    await empty.service.sweep(NOW);
    expect(
      (
        empty.notifier.send.mock.calls[0] as unknown as [
          string,
          { urgent: boolean },
        ]
      )[1].urgent,
    ).toBe(true);

    const quiet = make({
      ...healthy,
      workers: [],
      markers: [
        {
          key: markerKey({ id: 'workers', status: 'empty' }),
          at: minutesAgo(60),
        },
      ],
    });

    await expect(quiet.service.sweep(NOW)).resolves.toBe(0);
    expect(quiet.notifier.send).not.toHaveBeenCalled();
  });

  it('is silenced by POOL_AUDIT=off, and does not run twice at once', async () => {
    const off = make({ ...healthy, workers: [], env: { POOL_AUDIT: 'off' } });

    await expect(off.service.sweep(NOW)).resolves.toBe(0);
    expect(off.notifier.send).not.toHaveBeenCalled();

    const busy = make({ ...healthy, workers: [] });
    const first = busy.service.sweep(NOW);
    const second = await busy.service.sweep(NOW);

    await first;
    expect(second).toBe(0);
    expect(busy.notifier.send).toHaveBeenCalledTimes(1);
  });

  it('does not throw when sending fails', async () => {
    const { service, notifier } = make({ ...healthy, workers: [] });

    notifier.send.mockRejectedValueOnce(new Error('telegram down'));

    await expect(service.sweep(NOW)).resolves.toBe(0);
  });
});
