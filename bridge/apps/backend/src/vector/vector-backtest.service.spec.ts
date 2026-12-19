import { TelegramCommandRegistry } from '../loop/telegram-callbacks';
import type { BacktestReport } from './backtest';
import { VectorBacktestService } from './vector-backtest.service';

const READY: BacktestReport = {
  ready: true,
  reason: null,
  thenAt: new Date('2027-01-01T09:00:00Z'),
  nowAt: new Date('2027-04-01T09:00:00Z'),
  days: 90,
  horizons: [],
  sprints: { items: 0, done: 0, onGaps: 0, doneOnGaps: 0 },
};

function build(
  over: {
    settings?: Record<string, unknown>;
    report?: BacktestReport;
    telegram?: { ok: boolean };
    chat?: string | null;
  } = {},
) {
  const settings = {
    enabled: true,
    chatId: null,
    timezone: 'Europe/Moscow',
    lastBacktestQuarter: null as string | null,
    ...over.settings,
  };
  const vector = {
    settings: jest.fn(async () => settings),
    saveSettings: jest.fn(async (value: unknown) => value),
  };
  const sent: Array<Record<string, unknown>> = [];
  const telegram = {
    chatId: jest.fn(() => (over.chat === undefined ? '555' : over.chat)),
    request: jest.fn(async (_method: string, body: Record<string, unknown>) => {
      sent.push(body);

      return over.telegram?.ok === false
        ? { ok: false, reason: 'blocked' }
        : { ok: true };
    }),
  };
  const commands = new TelegramCommandRegistry();
  const service = new VectorBacktestService(
    vector as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    telegram as never,
    commands,
  );

  jest.spyOn(service, 'report').mockResolvedValue(over.report ?? READY);

  return { service, settings, vector, telegram, sent, commands };
}

const APRIL = new Date('2027-04-02T07:00:00Z');

describe('VectorBacktestService.sendIfDue', () => {
  it('does nothing while Vector is off', async () => {
    const { service, telegram } = build({ settings: { enabled: false } });

    expect(await service.sendIfDue(APRIL)).toBe('off');
    expect(telegram.request).not.toHaveBeenCalled();
  });

  it('waits when two forecasts are not far enough apart, without marking the quarter', async () => {
    const { service, settings, telegram } = build({
      report: { ...READY, ready: false, reason: 'рано' },
    });

    expect(await service.sendIfDue(APRIL)).toBe('not-ready');
    expect(telegram.request).not.toHaveBeenCalled();
    expect(settings.lastBacktestQuarter).toBeNull();
  });

  it('sends the report once and marks the quarter', async () => {
    const { service, settings, sent, vector } = build();

    expect(await service.sendIfDue(APRIL)).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(sent[0].chat_id).toBe('555');
    expect(String(sent[0].text)).toContain('Сверка прогнозов');
    expect(settings.lastBacktestQuarter).toBe('2027-Q2');
    expect(vector.saveSettings).toHaveBeenCalledTimes(1);

    // The same quarter again (a restart, a new leader): nothing more is sent.
    expect(await service.sendIfDue(new Date('2027-05-20T07:00:00Z'))).toBe(
      'not-due',
    );
    expect(sent).toHaveLength(1);
  });

  it('sends again in the next quarter', async () => {
    const { service, sent } = build({
      settings: { lastBacktestQuarter: '2027-Q2' },
    });

    expect(await service.sendIfDue(new Date('2027-07-01T07:00:00Z'))).toBe(
      'sent',
    );
    expect(sent).toHaveLength(1);
  });

  it('prefers the chat chosen for Vector over the default one', async () => {
    const { service, sent } = build({ settings: { chatId: '-100777' } });

    await service.sendIfDue(APRIL);

    expect(sent[0].chat_id).toBe('-100777');
  });

  it('keeps the quarter open when Telegram refuses, so the next tick tries again', async () => {
    const { service, settings } = build({ telegram: { ok: false } });

    expect(await service.sendIfDue(APRIL)).toBe('failed');
    expect(settings.lastBacktestQuarter).toBeNull();
  });

  it('fails without a chat to write to', async () => {
    const { service, telegram } = build({ chat: null });

    expect(await service.sendIfDue(APRIL)).toBe('failed');
    expect(telegram.request).not.toHaveBeenCalled();
  });

  it('counts the quarter in the owner’s time zone, not in UTC', async () => {
    // 2027-03-31 22:30 UTC is already April 1 in Moscow.
    const { service, settings } = build();

    await service.sendIfDue(new Date('2027-03-31T22:30:00Z'));

    expect(settings.lastBacktestQuarter).toBe('2027-Q2');
  });
});

describe('/vector_backtest', () => {
  it('shows the report on demand', async () => {
    const { service, commands } = build();

    service.onModuleInit();

    expect(await commands.dispatch('/vector_backtest', '')).toContain(
      'Сверка прогнозов',
    );
  });

  it('tick swallows a failure instead of crashing the schedule', async () => {
    const { service } = build();

    jest.spyOn(service, 'sendIfDue').mockRejectedValue(new Error('db down'));

    await expect(service.tick()).resolves.toBeUndefined();
  });
});
