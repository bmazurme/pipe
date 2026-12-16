import { AppController } from './app.controller';

const res = () => ({ status: jest.fn() }) as never;

describe('AppController health', () => {
  it('adds the state of the external heartbeat, never its address, when there is one', async () => {
    const app = {
      getHealthStatus: jest.fn().mockResolvedValue({
        status: 'ok',
        database: true,
        pendingMigrations: false,
      }),
    };
    const heartbeat = {
      status: jest.fn().mockReturnValue({
        configured: true,
        lastOkAt: 't',
        lastFailureAt: null,
        lastFailure: null,
        lastSkippedAt: null,
      }),
    };
    const controller = new AppController(app as never, heartbeat as never);

    await expect(controller.getHealthStatus(res())).resolves.toEqual({
      status: 'ok',
      database: true,
      pendingMigrations: false,
      externalHeartbeat: {
        configured: true,
        lastOkAt: 't',
        lastFailureAt: null,
        lastFailure: null,
        lastSkippedAt: null,
      },
    });
  });

  it('is the plain readiness without it (and the answer stays 503 when degraded)', async () => {
    const app = {
      getHealthStatus: jest.fn().mockResolvedValue({
        status: 'degraded',
        database: false,
        pendingMigrations: true,
      }),
    };
    const response = { status: jest.fn() };
    const controller = new AppController(app as never);

    await expect(
      controller.getHealthStatus(response as never),
    ).resolves.toEqual({
      status: 'degraded',
      database: false,
      pendingMigrations: true,
    });
    expect(response.status).toHaveBeenCalledWith(503);
  });

  describe('GET /api/v1/health/leader (R8)', () => {
    const leaderStatus = (leader: boolean) => ({
      site: 'vm',
      epoch: 2,
      enforce: true,
      leader,
      superseded: !leader,
      record: null,
      checkedAt: null,
      unreadable: false,
    });

    it('answers 200 while this site leads', () => {
      const response = { status: jest.fn() };
      const controller = new AppController({} as never, undefined, {
        status: () => leaderStatus(true),
      } as never);

      expect(controller.getLeader(response as never)).toMatchObject({
        leader: true,
      });
      expect(response.status).not.toHaveBeenCalled();
    });

    it('answers 503 once it was replaced', () => {
      const response = { status: jest.fn() };
      const controller = new AppController({} as never, undefined, {
        status: () => leaderStatus(false),
      } as never);

      expect(controller.getLeader(response as never)).toMatchObject({
        leader: false,
        superseded: true,
      });
      expect(response.status).toHaveBeenCalledWith(503);
    });

    it('is «the only site» when there is no leader service at all', () => {
      const response = { status: jest.fn() };

      expect(
        new AppController({} as never).getLeader(response as never),
      ).toMatchObject({ site: 'single', leader: true });
      expect(response.status).not.toHaveBeenCalled();
    });
  });
});
