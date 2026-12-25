import { LINK_TTL_MS, VpnLinkResolver } from './vpn-link-resolver.service';

function build() {
  const connections = {
    getActive: jest.fn().mockResolvedValue({ id: 8 }),
    findStandby: jest.fn().mockResolvedValue([]),
  };
  const vpn = {
    getConnectionLinks: jest.fn().mockResolvedValue(['vless://a']),
  };
  const subscriptions = {
    resolve: jest
      .fn()
      .mockResolvedValue({ link: 'vless://sub', links: ['vless://sub'] }),
  };
  const resolver = new VpnLinkResolver(
    connections as never,
    vpn as never,
    subscriptions as never,
  );

  return { resolver, connections, vpn, subscriptions };
}

describe('VpnLinkResolver', () => {
  afterEach(() => jest.restoreAllMocks());

  it('asks the panel once per minute per connection, however often workers poll', async () => {
    const { resolver, vpn } = build();

    await Promise.all([resolver.resolve(7), resolver.resolve(7)]);
    await resolver.resolve(7);

    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(1);

    const later = Date.now() + LINK_TTL_MS + 1;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    await resolver.resolve(7);

    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(2);
  });

  it("resolves 'active' to the page's active connection", async () => {
    const { resolver, vpn } = build();

    await resolver.resolve('active');

    expect(vpn.getConnectionLinks).toHaveBeenCalledWith(8);
  });

  it('keeps handing out the last good link while the panel is down, but throws if there never was one', async () => {
    const { resolver, vpn } = build();

    await resolver.resolve(7);
    vpn.getConnectionLinks.mockRejectedValue(new Error('down'));
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + LINK_TTL_MS + 1);

    await expect(resolver.resolve(7)).resolves.toBe('vless://a');
    await expect(resolver.resolve(9)).rejects.toThrow('down');
  });
});

describe('VpnLinkResolver stale-while-revalidate', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns the stale link without awaiting a hanging panel', async () => {
    const { resolver, vpn } = build();

    await resolver.resolve(7);
    vpn.getConnectionLinks.mockReturnValue(new Promise(() => undefined));
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + LINK_TTL_MS + 1);

    await expect(resolver.resolve(7)).resolves.toBe('vless://a');
    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(2);
  });

  it('does not ask the panel again within one TTL after a failed refresh', async () => {
    const { resolver, vpn } = build();

    await resolver.resolve(7);
    vpn.getConnectionLinks.mockRejectedValue(new Error('down'));
    const start = Date.now() + LINK_TTL_MS + 1;
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);

    await resolver.resolve(7);
    await new Promise((r) => setImmediate(r));
    await resolver.resolve(7);
    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(2);

    now.mockReturnValue(start + LINK_TTL_MS);
    await resolver.resolve(7);
    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(3);
  });
});

describe('VpnLinkResolver: a panel that never answered', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is not asked again within one TTL, and is asked again after it', async () => {
    const { resolver, vpn } = build();
    vpn.getConnectionLinks.mockRejectedValue(new Error('down'));
    const start = Date.now();
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);

    await expect(resolver.resolve(9)).rejects.toThrow('down');
    now.mockReturnValue(start + LINK_TTL_MS - 1);
    await expect(resolver.resolve(9)).rejects.toThrow('down');
    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(1);

    now.mockReturnValue(start + LINK_TTL_MS);
    await expect(resolver.resolve(9)).rejects.toThrow('down');
    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(2);
  });
});

describe('VpnLinkResolver: a subscription link of a worker', () => {
  afterEach(() => jest.restoreAllMocks());

  it('fetches the subscription once a minute, however often the worker polls', async () => {
    const { resolver, subscriptions } = build();

    await resolver.resolveSubscription('https://p.example/sub/a');
    await resolver.resolveSubscription('https://p.example/sub/a');
    await resolver.resolveSubscription('https://p.example/sub/b');

    expect(subscriptions.resolve).toHaveBeenCalledTimes(2);
    await expect(
      resolver.resolveSubscription('https://p.example/sub/a'),
    ).resolves.toBe('vless://sub');
  });

  it('keeps handing out the last good link while the provider is down, and tries again after a TTL', async () => {
    const { resolver, subscriptions } = build();

    await resolver.resolveSubscription('https://p.example/sub/a');
    subscriptions.resolve.mockRejectedValue(new Error('down'));
    const start = Date.now() + LINK_TTL_MS + 1;
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);

    await expect(
      resolver.resolveSubscription('https://p.example/sub/a'),
    ).resolves.toBe('vless://sub');
    await resolver.resolveSubscription('https://p.example/sub/a');
    expect(subscriptions.resolve).toHaveBeenCalledTimes(2);

    now.mockReturnValue(start + LINK_TTL_MS);
    await resolver.resolveSubscription('https://p.example/sub/a');
    expect(subscriptions.resolve).toHaveBeenCalledTimes(3);
  });

  it('fails when a link was never fetched successfully', async () => {
    const { resolver, subscriptions } = build();
    subscriptions.resolve.mockRejectedValue(new Error('down'));

    await expect(
      resolver.resolveSubscription('https://p.example/sub/new'),
    ).rejects.toThrow('down');
  });

  it('checks a link fresh, without the cache', async () => {
    const { resolver, subscriptions } = build();

    await resolver.resolveSubscription('https://p.example/sub/a');
    await resolver.checkSubscription('https://p.example/sub/a');

    expect(subscriptions.resolve).toHaveBeenCalledTimes(2);
  });
});

describe('VpnLinkResolver: a subscription link, stale-while-revalidate', () => {
  afterEach(() => jest.restoreAllMocks());

  it('serves a stale link at once while the provider hangs', async () => {
    const { resolver, subscriptions } = build();

    await resolver.resolveSubscription('https://p.example/sub/a');
    subscriptions.resolve.mockReturnValue(new Promise(() => undefined));
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + LINK_TTL_MS + 1);

    await expect(
      resolver.resolveSubscriptionMany('https://p.example/sub/a'),
    ).resolves.toEqual(['vless://sub']);
    expect(subscriptions.resolve).toHaveBeenCalledTimes(2);
  });

  it('remembers a never-resolved failure for a TTL', async () => {
    const { resolver, subscriptions } = build();
    subscriptions.resolve.mockRejectedValue(new Error('down'));
    const start = Date.now();
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);

    await expect(
      resolver.resolveSubscription('https://p.example/sub/n'),
    ).rejects.toThrow('down');
    now.mockReturnValue(start + LINK_TTL_MS - 1);
    await expect(
      resolver.resolveSubscription('https://p.example/sub/n'),
    ).rejects.toThrow('down');
    expect(subscriptions.resolve).toHaveBeenCalledTimes(1);

    now.mockReturnValue(start + LINK_TTL_MS);
    await expect(
      resolver.resolveSubscription('https://p.example/sub/n'),
    ).rejects.toThrow('down');
    expect(subscriptions.resolve).toHaveBeenCalledTimes(2);
  });

  it('shares one download between concurrent first calls', async () => {
    const { resolver, subscriptions } = build();

    await Promise.all([
      resolver.resolveSubscription('https://p.example/sub/c'),
      resolver.resolveSubscription('https://p.example/sub/c'),
    ]);

    expect(subscriptions.resolve).toHaveBeenCalledTimes(1);
  });
});

describe('VpnLinkResolver: the pool', () => {
  afterEach(() => jest.restoreAllMocks());

  it('hands the whole pool of a connection and caches it as one', async () => {
    const { resolver, vpn } = build();
    vpn.getConnectionLinks.mockResolvedValue(['vless://a', 'vless://b']);

    await expect(resolver.resolveMany(7)).resolves.toEqual([
      'vless://a',
      'vless://b',
    ]);
    await expect(resolver.resolve(7)).resolves.toBe('vless://a');
    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(1);
  });

  it("hands the whole pool of a worker's own subscription, capped, and keeps the first for the single-link caller", async () => {
    const { resolver, subscriptions } = build();
    const many = Array.from({ length: 9 }, (_, i) => `vless://n${i}`);
    subscriptions.resolve.mockResolvedValue({ link: many[0], links: many });

    const pool = await resolver.resolveSubscriptionMany(
      'https://p.example/sub/a',
    );

    expect(pool).toHaveLength(6);
    expect(pool[0]).toBe('vless://n0');
    await expect(
      resolver.resolveSubscription('https://p.example/sub/a'),
    ).resolves.toBe('vless://n0');
  });
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('VpnLinkResolver: the cold standby', () => {
  afterEach(() => jest.restoreAllMocks());

  const linksByConnection =
    (map: Record<number, string[] | Error>) => (id: number) => {
      const links = map[id];

      return links instanceof Error
        ? Promise.reject(links)
        : Promise.resolve(links ?? []);
    };

  it("keeps the active connection's links to themselves: 'active' no longer carries the standby", async () => {
    const { resolver, connections, vpn } = build();

    connections.findStandby.mockResolvedValue([{ id: 9, name: 'gru' }]);
    vpn.getConnectionLinks.mockImplementation(
      linksByConnection({ 8: ['vless://paper'], 9: ['vless://gru'] }),
    );

    await expect(resolver.resolveMany('active')).resolves.toEqual([
      'vless://paper',
    ]);
    expect(connections.findStandby).not.toHaveBeenCalled();
  });

  it('hands the links of the standby connections, without repeating one the main pool has, capped', async () => {
    const { resolver, connections, vpn } = build();
    const many = Array.from({ length: 8 }, (_, i) => `vless://g${i}`);

    connections.findStandby.mockResolvedValue([
      { id: 9, name: 'gru' },
      { id: 10, name: 'other' },
    ]);
    vpn.getConnectionLinks.mockImplementation(
      linksByConnection({ 9: ['vless://same', ...many], 10: ['vless://g0'] }),
    );

    await resolver.resolveStandby(['vless://same']);
    await flush();
    const standby = await resolver.resolveStandby(['vless://same']);

    expect(standby).toHaveLength(6);
    expect(standby).not.toContain('vless://same');
    expect(new Set(standby).size).toBe(6);
  });

  it('skips a standby connection that cannot be read, and says so once', async () => {
    const { resolver, connections, vpn } = build();
    const warn = jest
      .spyOn(resolver['logger'], 'warn')
      .mockImplementation(() => undefined);

    connections.findStandby.mockResolvedValue([
      { id: 9, name: 'gru' },
      { id: 10, name: 'ok' },
    ]);
    vpn.getConnectionLinks.mockImplementation(
      linksByConnection({ 9: new Error('panel down'), 10: ['vless://ok'] }),
    );

    await resolver.resolveStandby();
    await flush();
    await expect(resolver.resolveStandby()).resolves.toEqual(['vless://ok']);
    await expect(resolver.resolveStandby()).resolves.toEqual(['vless://ok']);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('gru');
  });

  it('tells the unreadable-alert service about a standby that cannot be read, and about the first one that can', async () => {
    const { connections, vpn } = build();
    const unreadable = { recordFailure: jest.fn(), recordSuccess: jest.fn() };
    const withAlerts = new VpnLinkResolver(
      connections as never,
      vpn as never,
      { resolve: jest.fn() } as never,
      unreadable as never,
    );

    jest
      .spyOn(withAlerts['logger'], 'warn')
      .mockImplementation(() => undefined);
    connections.findStandby.mockResolvedValue([
      { id: 9, name: 'gru' },
      { id: 10, name: 'ok' },
    ]);
    vpn.getConnectionLinks.mockImplementation(
      linksByConnection({ 9: new Error('panel down'), 10: ['vless://ok'] }),
    );

    await withAlerts.resolveStandby();
    await flush();

    expect(unreadable.recordFailure).toHaveBeenCalledWith(
      { id: 9, name: 'gru' },
      'standby',
      expect.objectContaining({ message: 'panel down' }),
    );
    expect(unreadable.recordSuccess).toHaveBeenCalledWith(10);
  });

  it('never waits on a cold standby: answers at once with the others, and picks the new links up later', async () => {
    const { resolver, connections, vpn } = build();
    let settle: (links: string[]) => void = () => undefined;

    connections.findStandby.mockResolvedValue([
      { id: 9, name: 'dead' },
      { id: 10, name: 'ok' },
    ]);
    vpn.getConnectionLinks.mockImplementation((id: number) =>
      id === 9
        ? new Promise<string[]>((resolve) => (settle = resolve))
        : Promise.resolve(['vless://ok']),
    );

    await resolver.resolveStandby();
    await flush();
    await expect(resolver.resolveStandby()).resolves.toEqual(['vless://ok']);

    settle(['vless://late']);
    await flush();

    await expect(resolver.resolveStandby()).resolves.toEqual([
      'vless://late',
      'vless://ok',
    ]);
  });

  it('cachedLinks hands out stale links at once and starts exactly one background refresh, not another within a TTL of a failure', async () => {
    const { resolver, vpn } = build();
    const connection = { id: 7, name: 'main' };

    await resolver.resolve(7);
    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(1);

    // stale, and the panel never answers: the stale links come back at once
    vpn.getConnectionLinks.mockReturnValue(new Promise(() => undefined));
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + LINK_TTL_MS + 1);

    expect(resolver.cachedLinks(connection)).toEqual(['vless://a']);
    expect(resolver.cachedLinks(connection)).toEqual(['vless://a']);
    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(2);
  });

  it('cachedLinks is empty for a connection never read, refreshes it behind the call, and backs off after a failure', async () => {
    const { resolver, vpn } = build();
    const warn = jest
      .spyOn(resolver['logger'], 'warn')
      .mockImplementation(() => undefined);

    vpn.getConnectionLinks.mockRejectedValue(new Error('panel down'));

    expect(resolver.cachedLinks({ id: 9, name: 'gru' })).toEqual([]);
    await flush();
    expect(resolver.cachedLinks({ id: 9, name: 'gru' })).toEqual([]);
    await flush();

    expect(vpn.getConnectionLinks).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('link-probe channel source');
  });

  it('is empty when no connection is marked standby', async () => {
    const { resolver } = build();

    await expect(resolver.resolveStandby(['vless://a'])).resolves.toEqual([]);
  });
});
