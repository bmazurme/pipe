import { WorkersService } from './workers.service';

describe('WorkersService.configFor: independent queries run together', () => {
  it('starts the touch, the version update and the VPN resolution before any resolves', async () => {
    const worker = {
      id: 1,
      name: 'box',
      enabled: true,
      models: null,
      pollIntervalSec: 10,
      jobTimeoutSec: 1800,
      proxyUrl: null,
      chatEnabled: true,
      jobsEnabled: true,
      vpnSource: 'active',
      vpnLink: null,
      version: '0.1.0',
      lastSeenAt: new Date(0),
      limitsRefreshMin: 0,
      limitsRefreshRequestedAt: null,
      capabilities: null,
    };
    const releases: Array<() => void> = [];
    const deferred = <T>(value: T) =>
      new Promise<T>((resolve) => {
        releases.push(() => resolve(value));
      });
    const workersRepo = {
      findOneBy: jest.fn().mockResolvedValue(worker),
      update: jest.fn().mockImplementation(() => deferred({ affected: 1 })),
    };
    const vpnLinks = {
      resolve: jest.fn().mockImplementation(() => deferred([])),
    };
    const service = new WorkersService(
      workersRepo as never,
      vpnLinks as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const vpnSpy = jest.fn(() => deferred<string[]>([]));

    (service as unknown as { vpnLinksOf: typeof vpnSpy }).vpnLinksOf = vpnSpy;

    const pending = service.configFor(1, '0.2.0');

    await new Promise((r) => setImmediate(r));

    // touch + version update (two updates) and the VPN resolution have all started, none has resolved.
    expect(workersRepo.update).toHaveBeenCalledTimes(2);
    expect(vpnSpy).toHaveBeenCalledTimes(1);

    releases.forEach((release) => release());
    await expect(pending).resolves.toMatchObject({ id: 1 });
  });
});
