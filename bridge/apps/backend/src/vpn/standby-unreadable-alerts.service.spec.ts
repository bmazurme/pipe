import { AppLogService } from '../logs/app-log.service';
import { NotifyService } from '../telegram/notify.service';
import {
  StandbyUnreadableAlertsService,
  UNREADABLE_ALERT_AFTER_MS,
} from './standby-unreadable-alerts.service';
import { VpnConnectionsService } from './vpn-connections.service';

function setup() {
  const connections = {
    markUnreadable: jest.fn(async () => undefined),
    claimUnreadableAlert: jest.fn(async () => false),
    clearUnreadable: jest.fn(async () => null as unknown),
  };
  const appLogs = { record: jest.fn() };
  const notifier = { send: jest.fn(async () => true) };
  const alerts = new StandbyUnreadableAlertsService(
    connections as unknown as VpnConnectionsService,
    appLogs as unknown as AppLogService,
    notifier as unknown as NotifyService,
  );

  return { alerts, connections, appLogs, notifier };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const gru = { id: 9, name: 'gru' };
const timeout = new Error('VPN «gru»: подписка не ответила за 10000 мс');

describe('StandbyUnreadableAlertsService', () => {
  const originalEnv = process.env.VPN_ALERTS;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    delete process.env.VPN_ALERTS;
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalEnv === undefined) delete process.env.VPN_ALERTS;
    else process.env.VPN_ALERTS = originalEnv;
  });

  it('marks the start of the silence and stays quiet while it is younger than an hour', async () => {
    const { alerts, connections, notifier } = setup();

    alerts.recordFailure(gru, 'standby', timeout);
    await flush();

    expect(connections.markUnreadable).toHaveBeenCalledWith(9);
    expect(connections.claimUnreadableAlert).toHaveBeenCalledWith(
      9,
      UNREADABLE_ALERT_AFTER_MS,
    );
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('pages once, not urgent, with the reason and the «ЧТО СДЕЛАТЬ» block, and writes the app log', async () => {
    const { alerts, connections, notifier, appLogs } = setup();

    connections.claimUnreadableAlert.mockResolvedValue(true);
    alerts.recordFailure(gru, 'standby', timeout);
    await flush();

    expect(notifier.send).toHaveBeenCalledTimes(1);

    const call = notifier.send.mock.calls[0] as unknown as [string, unknown?];

    expect(call[0]).toContain('VPN «gru» не читается уже 1 ч');
    expect(call[0]).toContain('подписка не ответила за 10000 мс');
    expect(call[0]).toContain('ЧТО СДЕЛАТЬ:');
    expect(call[1]).toBeUndefined();
    expect(appLogs.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'vpn.unreadable', level: 'warn' }),
    );
  });

  it('asks the database about a connection once per five minutes, not on every failed attempt', async () => {
    const { alerts, connections } = setup();

    alerts.recordFailure(gru, 'standby', timeout);
    alerts.recordFailure(gru, 'standby', timeout);
    await flush();
    expect(connections.markUnreadable).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(5 * 60_000 + 1);
    alerts.recordFailure(gru, 'standby', timeout);
    await flush();
    expect(connections.markUnreadable).toHaveBeenCalledTimes(2);
  });

  it('keeps quiet when VPN_ALERTS=off, but the app log still says it', async () => {
    const { alerts, connections, notifier, appLogs } = setup();

    process.env.VPN_ALERTS = 'off';
    connections.claimUnreadableAlert.mockResolvedValue(true);
    alerts.recordFailure(gru, 'standby', timeout);
    await flush();

    expect(notifier.send).not.toHaveBeenCalled();
    expect(appLogs.record).toHaveBeenCalledTimes(1);
  });

  it('a database error is a warning, never an exception out of the resolver', async () => {
    const { alerts, connections } = setup();

    connections.markUnreadable.mockRejectedValue(new Error('db down'));

    expect(() => alerts.recordFailure(gru, 'standby', timeout)).not.toThrow();
    await flush();
  });

  it('a success writes nothing until something was marked, and asks the database once per process', async () => {
    const { alerts, connections } = setup();

    alerts.recordSuccess(9);
    alerts.recordSuccess(9);
    alerts.recordSuccess(9);
    await flush();

    expect(connections.clearUnreadable).toHaveBeenCalledTimes(1);
  });

  it('after a failure the next success asks again, and tells the owner only if they were told it was down', async () => {
    const { alerts, connections, notifier } = setup();

    alerts.recordSuccess(9);
    await flush();
    alerts.recordFailure(gru, 'standby', timeout);
    await flush();

    connections.clearUnreadable.mockResolvedValue({
      name: 'gru',
      wasAlerted: true,
    });
    alerts.recordSuccess(9);
    await flush();

    expect(connections.clearUnreadable).toHaveBeenCalledTimes(2);
    expect(notifier.send).toHaveBeenCalledTimes(1);
    expect((notifier.send.mock.calls[0] as unknown as [string])[0]).toContain(
      '«gru» снова читается',
    );
  });

  it('no «readable again» for an outage the owner was never told about', async () => {
    const { alerts, connections, notifier } = setup();

    connections.clearUnreadable.mockResolvedValue({
      name: 'gru',
      wasAlerted: false,
    });
    alerts.recordSuccess(9);
    await flush();

    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('a failed clear is retried by the next success', async () => {
    const { alerts, connections } = setup();

    connections.clearUnreadable.mockRejectedValueOnce(new Error('db down'));
    alerts.recordSuccess(9);
    await flush();
    alerts.recordSuccess(9);
    await flush();

    expect(connections.clearUnreadable).toHaveBeenCalledTimes(2);
  });
});
