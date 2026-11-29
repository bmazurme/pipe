import {
  SecurityEventsService,
  DEDUPE_MS,
  RETENTION_DAYS,
} from './security-events.service';

function setup(over: { recent?: number; notifySent?: boolean } = {}) {
  const saved: Array<Record<string, unknown>> = [];
  const repository = {
    create: jest.fn((row: object) => ({ ...row })),
    save: jest.fn(async (row: Record<string, unknown>) => {
      const stored = { id: saved.length + 1, createdAt: new Date(), ...row };

      saved.push(stored);

      return stored;
    }),
    update: jest.fn().mockResolvedValue(undefined),
    count: jest.fn().mockResolvedValue(over.recent ?? 0),
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    delete: jest.fn().mockResolvedValue({ affected: 2 }),
    createQueryBuilder: jest.fn(),
  };
  const notify = { send: jest.fn().mockResolvedValue(over.notifySent ?? true) };
  const service = new SecurityEventsService(
    repository as never,
    notify as never,
  );

  return { service, repository, notify, saved };
}

describe('SecurityEventsService.store', () => {
  it('writes the event with its severity, and redacts what it is given', async () => {
    const { service, saved } = setup();

    await service.store({
      kind: 'key.created',
      userId: 7,
      subject: 'sync на ноуте ghp_AbCdEfGhIjKlMnOpQrSt1234',
      detail: 'полный · 90 дн. Bearer abcdefghijklmnop12345',
      ip: '203.0.113.7',
      userAgent: 'curl/8',
    });

    expect(saved[0]).toMatchObject({
      userId: 7,
      kind: 'key.created',
      severity: 'info',
      ip: '203.0.113.7',
      userAgent: 'curl/8',
      notified: false,
    });
    expect(JSON.stringify(saved[0])).not.toContain('AbCdEf');
    expect(JSON.stringify(saved[0])).not.toContain('abcdefghijklmnop12345');
  });

  it('bounds the long fields', async () => {
    const { service, saved } = setup();

    await service.store({
      kind: 'action',
      subject: 's'.repeat(500),
      detail: 'd'.repeat(900),
      ip: 'i'.repeat(200),
      userAgent: 'u'.repeat(600),
    });

    expect((saved[0].subject as string).length).toBe(160);
    expect((saved[0].detail as string).length).toBe(300);
    expect((saved[0].ip as string).length).toBe(64);
    expect((saved[0].userAgent as string).length).toBe(255);
  });

  it('tells the owner at once about an alarm and remembers that it did', async () => {
    const { service, notify, repository } = setup();

    const row = await service.store({
      kind: 'login.emergency',
      userId: 1,
      ip: '203.0.113.7',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36',
    });

    expect(notify.send).toHaveBeenCalledWith(
      expect.stringContaining('🔴 Безопасность: Вход по аварийному ключу'),
      { urgent: true },
    );
    expect(repository.update).toHaveBeenCalledWith(row!.id, { notified: true });
  });

  it('does not say it told the owner when the message did not go', async () => {
    const { service, repository } = setup({ notifySent: false });

    await service.store({ kind: 'login.new_device', userId: 1 });

    expect(repository.update).not.toHaveBeenCalled();
  });

  it('keeps the record without a message when the caller has told the owner already', async () => {
    const { service, notify, saved } = setup();

    await service.store({ kind: 'login.emergency', silent: true });

    expect(notify.send).not.toHaveBeenCalled();
    expect(saved).toHaveLength(1);
  });

  it('does not message for an ordinary sign-in', async () => {
    const { service, notify } = setup();

    await service.store({ kind: 'login', userId: 1 });

    expect(notify.send).not.toHaveBeenCalled();
  });

  it('works without a notifier', async () => {
    const service = new SecurityEventsService(setup().repository as never);

    await expect(
      service.store({ kind: 'login.emergency' }),
    ).resolves.toMatchObject({ kind: 'login.emergency' });
  });
});

describe('SecurityEventsService — piles of small events', () => {
  it('raises one alarm when enough have piled up, then waits out the cooldown', async () => {
    const { service, notify, saved } = setup({ recent: 5 });

    await service.store({ kind: 'login.denied', subject: 'вход через yandex' });

    const burst = saved.find((row) => row.kind === 'burst');

    expect(burst).toMatchObject({
      severity: 'alert',
      subject: '5 отклонённых попыток входа за 10 мин',
    });
    expect(notify.send).toHaveBeenCalledTimes(1);

    await service.store({ kind: 'login.denied', subject: 'вход через yandex' });

    expect(saved.filter((row) => row.kind === 'burst')).toHaveLength(1);
    expect(notify.send).toHaveBeenCalledTimes(1);
  });

  it('raises nothing below the threshold', async () => {
    const { service, saved } = setup({ recent: 2 });

    await service.store({ kind: 'login.denied' });

    expect(saved.some((row) => row.kind === 'burst')).toBe(false);
  });
});

describe('SecurityEventsService — a client that keeps asking with a dead key', () => {
  it('is one line per window for the same key from the same place, and separate lines for others', async () => {
    const { service, saved } = setup();
    const dead = {
      kind: 'key.rejected' as const,
      subject: 'ключ API',
      detail: 'brk_dead…',
      ip: '203.0.113.7',
    };

    expect(await service.store(dead)).not.toBeNull();
    expect(await service.store(dead)).toBeNull();
    expect(await service.store({ ...dead, ip: '198.51.100.1' })).not.toBeNull();
    expect(await service.store({ ...dead, detail: 'brk_oth…' })).not.toBeNull();
    expect(saved).toHaveLength(3);
    expect(DEDUPE_MS['key.rejected']).toBe(5 * 60_000);
  });

  it('records the same key again once the window is over', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-28T12:00:00Z'));

    const { service } = setup();
    const dead = {
      kind: 'key.rejected' as const,
      subject: 'ключ API',
      detail: 'brk_dead…',
      ip: '203.0.113.7',
    };

    await service.store(dead);
    jest.setSystemTime(new Date('2026-11-28T12:06:00Z'));

    expect(await service.store(dead)).not.toBeNull();
    jest.useRealTimers();
  });
});

describe('SecurityEventsService.record', () => {
  it('never throws, whatever the database does', async () => {
    const { service, repository } = setup();

    repository.save.mockRejectedValue(new Error('db down'));

    expect(() => service.record({ kind: 'login' })).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
  });
});

describe('SecurityEventsService.list / summary / prune', () => {
  it('lists newest first, within the period, bounded', async () => {
    const { service, repository } = setup();

    await service.list({
      days: 7,
      kind: 'login',
      severity: 'notice',
      limit: 9999,
    });

    const options = repository.find.mock.calls[0][0];

    expect(options.order).toEqual({ createdAt: 'DESC', id: 'DESC' });
    expect(options.take).toBe(500);
    expect(options.where).toMatchObject({ kind: 'login', severity: 'notice' });
  });

  it('counts by severity and kind, and says when the last alarm was', async () => {
    const { service, repository } = setup();
    const builder = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      addGroupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([
        { kind: 'login', severity: 'info', count: '12' },
        { kind: 'login.new_device', severity: 'notice', count: '1' },
        { kind: 'burst', severity: 'alert', count: '2' },
      ]),
    };
    const at = new Date('2026-11-27T10:00:00Z');

    repository.createQueryBuilder.mockReturnValue(builder);
    repository.findOne.mockResolvedValue({ createdAt: at });

    await expect(service.summary(30)).resolves.toEqual({
      days: 30,
      total: 15,
      bySeverity: { info: 12, notice: 1, alert: 2 },
      byKind: { login: 12, 'login.new_device': 1, burst: 2 },
      lastAlertAt: at,
    });
  });

  it('forgets what is older than a year', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-28T00:00:00Z'));

    const { service, repository } = setup();

    await service.prune();

    const where = repository.delete.mock.calls[0][0].createdAt;

    expect(where._value.getTime()).toBe(
      Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    jest.useRealTimers();
  });

  it('does not throw when the prune fails', async () => {
    const { service, repository } = setup();

    repository.delete.mockRejectedValue(new Error('db down'));

    await expect(service.prune()).resolves.toBeUndefined();
  });
});
