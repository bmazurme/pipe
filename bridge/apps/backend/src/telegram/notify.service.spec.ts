import { NotificationSettingsService } from './notification-settings.service';
import { NotifyService } from './notify.service';

const MSK_NIGHT = new Date('2026-10-07T22:30:00Z'); // 01:30 Moscow
const MSK_DAY = new Date('2026-10-08T09:00:00Z'); // 12:00 Moscow

function setup(config: Record<string, string> = {}, now = MSK_NIGHT) {
  jest.useFakeTimers().setSystemTime(now);

  const telegram = {
    isConfigured: jest.fn().mockReturnValue(true),
    send: jest.fn().mockResolvedValue(true),
    sendWithButtons: jest.fn().mockResolvedValue(true),
  };
  const rows: Array<{
    id: number;
    text: string;
    buttons: string | null;
    createdAt: Date;
  }> = [];
  let nextId = 1;
  const outbox = {
    save: jest.fn(async (row: { text: string; buttons: string | null }) => {
      rows.push({ id: nextId++, createdAt: new Date(), ...row });
    }),
    find: jest.fn(async () => [...rows]),
    delete: jest.fn(async (ids: number | number[]) => {
      for (const id of [ids].flat()) {
        rows.splice(
          rows.findIndex((row) => row.id === id),
          1,
        );
      }
    }),
  };
  const settings = new NotificationSettingsService(
    { findOne: jest.fn().mockResolvedValue(null) } as never,
    { get: (key: string) => config[key] } as never,
  );
  const service = new NotifyService(
    telegram as never,
    settings as never,
    outbox as never,
  );

  return { service, telegram, outbox, rows };
}

describe('NotifyService', () => {
  afterEach(() => jest.useRealTimers());

  it('sends immediately outside quiet hours', async () => {
    const { service, telegram, outbox } = setup({}, MSK_DAY);

    await service.send('hello');

    expect(telegram.send).toHaveBeenCalledWith('hello');
    expect(outbox.save).not.toHaveBeenCalled();
  });

  it('queues instead of sending during quiet hours', async () => {
    const { service, telegram, rows } = setup();

    await expect(service.send('night event')).resolves.toBe(true);

    expect(telegram.send).not.toHaveBeenCalled();
    expect(rows.map((row) => row.text)).toEqual(['night event']);
  });

  it('does not queue when Telegram is not configured', async () => {
    const { service, telegram, rows } = setup();
    telegram.isConfigured.mockReturnValue(false);

    await expect(service.send('x')).resolves.toBe(false);
    expect(rows).toHaveLength(0);
  });

  it('can be switched off', async () => {
    const { service, telegram } = setup({ NOTIFY_QUIET_HOURS: 'off' });

    await service.send('now');

    expect(telegram.send).toHaveBeenCalledWith('now');
  });

  it('keeps button messages queued with their keyboard', async () => {
    const { service, telegram, rows } = setup();
    const buttons = [[{ text: 'Merge', callback_data: 'merge:1:abc' }]];

    await service.sendWithButtons('PR ready', buttons);

    expect(telegram.sendWithButtons).not.toHaveBeenCalled();
    expect(JSON.parse(rows[0].buttons as string)).toEqual(buttons);
  });

  describe('flush', () => {
    it('does nothing while it is still quiet', async () => {
      const { service, telegram, outbox } = setup();

      await service.flush();

      expect(outbox.find).not.toHaveBeenCalled();
      expect(telegram.send).not.toHaveBeenCalled();
    });

    it('sends one digest in the morning and empties the queue', async () => {
      const { service, telegram, rows } = setup();
      await service.send('first');
      await service.send('second');

      jest.setSystemTime(new Date('2026-10-08T05:01:00Z')); // 08:01 Moscow
      await service.flush();

      expect(telegram.send).toHaveBeenCalledTimes(1);
      expect(telegram.send.mock.calls[0][0]).toContain('(2)');
      expect(telegram.send.mock.calls[0][0]).toContain('first');
      expect(telegram.send.mock.calls[0][0]).toContain('second');
      expect(rows).toHaveLength(0);
    });

    it('re-sends button messages individually so the buttons keep working', async () => {
      const { service, telegram, rows } = setup();
      const buttons = [[{ text: 'Merge', callback_data: 'merge:1:abc' }]];
      await service.sendWithButtons('PR ready', buttons);

      jest.setSystemTime(new Date('2026-10-08T05:01:00Z'));
      await service.flush();

      expect(telegram.sendWithButtons).toHaveBeenCalledWith(
        '🌙 PR ready',
        buttons,
      );
      expect(rows).toHaveLength(0);
    });

    it('keeps the queue when Telegram refuses, to retry on the next tick', async () => {
      const { service, telegram, rows } = setup();
      await service.send('keep me');
      telegram.send.mockResolvedValue(false);

      jest.setSystemTime(new Date('2026-10-08T05:01:00Z'));
      await service.flush();

      expect(rows).toHaveLength(1);

      telegram.send.mockResolvedValue(true);
      await service.flush();

      expect(rows).toHaveLength(0);
    });
  });
});

describe('NotifyService urgent and weekends', () => {
  afterEach(() => jest.useRealTimers());

  const SATURDAY_NOON = new Date('2026-10-31T09:00:00Z');

  function make(
    now: Date,
    over: { quietWeekends?: boolean; allowUrgent?: boolean } = {},
  ) {
    jest.useFakeTimers().setSystemTime(now);

    const telegram = {
      isConfigured: jest.fn().mockReturnValue(true),
      send: jest.fn().mockResolvedValue(true),
      sendWithButtons: jest.fn().mockResolvedValue(true),
    };
    const save = jest.fn().mockResolvedValue(undefined);
    const settings = {
      effective: jest.fn().mockResolvedValue({
        window: { startMin: 23 * 60, endMin: 8 * 60 },
        timezone: 'Europe/Moscow',
        quietWeekends: over.quietWeekends ?? false,
        allowUrgent: over.allowUrgent ?? true,
      }),
    };
    const service = new NotifyService(
      telegram as never,
      settings as never,
      { save, find: jest.fn().mockResolvedValue([]) } as never,
    );

    return { service, telegram, save };
  }

  it('holds an ordinary notification on a quiet weekend afternoon, outside the daily window', async () => {
    const { service, telegram, save } = make(SATURDAY_NOON, {
      quietWeekends: true,
    });

    await service.send('weekend event');

    expect(telegram.send).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith({
      text: 'weekend event',
      buttons: null,
      kind: 'quiet',
    });
  });

  it('delivers the same notification on a weekend when weekends are not quiet', async () => {
    const { service, telegram } = make(SATURDAY_NOON);

    await service.send('weekend event');

    expect(telegram.send).toHaveBeenCalledWith('weekend event');
  });

  it('lets an urgent notification through the silence, also with buttons', async () => {
    const { service, telegram, save } = make(SATURDAY_NOON, {
      quietWeekends: true,
    });

    await service.send('VPN down', { urgent: true });
    await service.sendWithButtons(
      'Merge?',
      [[{ text: 'ok', callback_data: 'x' }]],
      {
        urgent: true,
      },
    );

    expect(telegram.send).toHaveBeenCalledWith('VPN down');
    expect(telegram.sendWithButtons).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('queues an urgent notification too when the owner switched urgent off', async () => {
    const { service, telegram, save } = make(SATURDAY_NOON, {
      quietWeekends: true,
      allowUrgent: false,
    });

    await service.send('VPN down', { urgent: true });

    expect(telegram.send).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  describe('NotifyService: the other way out', () => {
    afterEach(() => jest.useRealTimers());

    function withFallback(sent: boolean) {
      jest.useFakeTimers().setSystemTime(MSK_DAY);
      const telegram = {
        isConfigured: jest.fn().mockReturnValue(true),
        send: jest.fn().mockResolvedValue(sent),
        sendWithButtons: jest.fn().mockResolvedValue(sent),
        unreachableNow: jest.fn().mockReturnValue(false),
      };
      const fallback = { mirror: jest.fn() };
      const settings = new NotificationSettingsService(
        { findOne: jest.fn().mockResolvedValue(null) } as never,
        { get: () => undefined } as never,
      );
      const service = new NotifyService(
        telegram as never,
        settings as never,
        {} as never,
        fallback as never,
      );

      return { service, fallback };
    }

    it('hands an urgent notification that Telegram did not carry to the other channel', async () => {
      const { service, fallback } = withFallback(false);

      await expect(service.send('VPN down', { urgent: true })).resolves.toBe(
        false,
      );

      expect(fallback.mirror).toHaveBeenCalledWith('VPN down');
    });

    it('does the same for an urgent notification with buttons', async () => {
      const { service, fallback } = withFallback(false);

      await service.sendWithButtons(
        'Deploy failed',
        [[{ text: 'Retry', callback_data: 'x' }]],
        { urgent: true },
      );

      expect(fallback.mirror).toHaveBeenCalledWith('Deploy failed');
    });

    it('leaves an ordinary notification alone, and an urgent one Telegram did carry', async () => {
      const down = withFallback(false);
      const up = withFallback(true);

      await down.service.send('CI finished');
      await up.service.send('VPN down', { urgent: true });

      expect(down.fallback.mirror).not.toHaveBeenCalled();
      expect(up.fallback.mirror).not.toHaveBeenCalled();
    });
  });
});

describe('NotifyService: Telegram unreachable (the message is kept, not lost)', () => {
  afterEach(() => jest.useRealTimers());

  function make(
    over: { unreachable?: boolean; channels?: number; queued?: number } = {},
  ) {
    jest.useFakeTimers().setSystemTime(MSK_DAY);

    const telegram = {
      isConfigured: jest.fn().mockReturnValue(true),
      send: jest.fn().mockResolvedValue(false),
      sendWithButtons: jest.fn().mockResolvedValue(false),
      unreachableNow: jest.fn().mockReturnValue(over.unreachable ?? true),
    };
    const rows: Array<{
      id: number;
      text: string;
      buttons: string | null;
      createdAt: Date;
      kind: string;
    }> = [];
    let nextId = 1;
    const outbox = {
      save: jest.fn(
        async (row: { text: string; buttons: string | null; kind: string }) => {
          rows.push({ id: nextId++, createdAt: new Date(), ...row });
        },
      ),
      count: jest.fn().mockResolvedValue(over.queued ?? 0),
      find: jest.fn(async () => [...rows]),
      delete: jest.fn(async (ids: number | number[]) => {
        for (const id of [ids].flat())
          rows.splice(
            rows.findIndex((row) => row.id === id),
            1,
          );
      }),
    };
    const fallback = {
      mirror: jest.fn(),
      channels: jest.fn().mockReturnValue(
        Array.from({ length: over.channels ?? 0 }, () => ({
          name: 'webhook',
          target: 'ntfy',
        })),
      ),
    };
    const settings = new NotificationSettingsService(
      { findOne: jest.fn().mockResolvedValue(null) } as never,
      { get: () => undefined } as never,
    );
    const service = new NotifyService(
      telegram as never,
      settings as never,
      outbox as never,
      fallback as never,
    );

    return { service, telegram, outbox, rows, fallback };
  }

  it('keeps an ordinary notification Telegram could not be reached for, and sends it in the next flush', async () => {
    const { service, telegram, outbox, rows } = make();

    await expect(service.send('deploy finished')).resolves.toBe(true);
    expect(outbox.save).toHaveBeenCalledWith({
      text: 'deploy finished',
      buttons: null,
      kind: 'quiet',
    });
    expect(rows).toHaveLength(1);

    // Telegram is back: the flush delivers it as the digest and empties the queue
    telegram.send.mockResolvedValue(true);
    await service.flush();
    expect(telegram.send).toHaveBeenLastCalledWith(
      expect.stringContaining('deploy finished'),
    );
    expect(rows).toHaveLength(0);
  });

  it('keeps it while Telegram is still down: the queue stays intact', async () => {
    const { service, rows } = make();

    await service.send('a');
    await service.flush();

    expect(rows).toHaveLength(1);
  });

  it('does not keep what Telegram REFUSED (that would never end): false, as before', async () => {
    const { service, outbox } = make({ unreachable: false });

    await expect(service.send('x')).resolves.toBe(false);
    expect(outbox.save).not.toHaveBeenCalled();
  });

  it('keeps a message with buttons, with its buttons', async () => {
    const { service, outbox } = make();
    const buttons = [[{ text: 'Merge', callback_data: 'm1' }]];

    await expect(service.sendWithButtons('PR ready', buttons)).resolves.toBe(
      true,
    );
    expect(outbox.save).toHaveBeenCalledWith({
      text: 'PR ready',
      buttons: JSON.stringify(buttons),
      kind: 'quiet',
    });
  });

  it('an urgent notice that went out by webhook/e-mail is not queued for Telegram too; one with no other way is', async () => {
    const withWay = make({ channels: 1 });
    const without = make({ channels: 0 });

    await expect(
      withWay.service.send('VPN down', { urgent: true }),
    ).resolves.toBe(false);
    expect(withWay.fallback.mirror).toHaveBeenCalledWith('VPN down');
    expect(withWay.outbox.save).not.toHaveBeenCalled();

    await expect(
      without.service.send('VPN down', { urgent: true }),
    ).resolves.toBe(true);
    expect(without.outbox.save).toHaveBeenCalledTimes(1);
  });

  it('stops adding when the queue is already long (an outage of days)', async () => {
    const { service, outbox } = make({ queued: 300 });

    await expect(service.send('more')).resolves.toBe(false);
    expect(outbox.save).not.toHaveBeenCalled();
  });

  it('the same text again while it waits is not queued twice', async () => {
    const { service, outbox } = make();

    await service.send('same');
    await service.send('same');

    expect(outbox.save).toHaveBeenCalledTimes(1);
  });
});
