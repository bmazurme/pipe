import type { ConfigService } from '@nestjs/config';

import type { NotifyService } from '../telegram/notify.service';
import type { ReminderMarker } from './entities/reminder-marker.entity';
import { ReportsReleaseKeyReminderService } from './reports-release-key-reminder.service';
import type { ReportsReleaseService } from './reports-release.service';

const NOW = new Date('2026-12-17T09:00:00Z');
const DAY = 24 * 3_600_000;

function make(
  options: {
    status?: { enabled: boolean; keyIds: string[]; invalid: number };
    markers?: Array<{ key: string; at: Date }>;
    off?: boolean;
    send?: boolean;
  } = {},
) {
  const rows = [...(options.markers ?? [])];
  const markers = {
    find: jest.fn(async () => rows as ReminderMarker[]),
    upsert: jest.fn(async (row: { key: string; at: Date }) => {
      const at = rows.findIndex((entry) => entry.key === row.key);

      if (at >= 0) rows[at] = row;
      else rows.push(row);
    }),
  };
  const notifier = { send: jest.fn().mockResolvedValue(options.send ?? true) };
  const releases = {
    getSigningStatus: jest
      .fn()
      .mockReturnValue(
        options.status ?? { enabled: true, keyIds: ['7caf9990'], invalid: 0 },
      ),
  };
  const config = {
    get: (name: string) =>
      name === 'REPORTS_RELEASE_KEY_REMINDER' && options.off
        ? 'off'
        : undefined,
  } as unknown as ConfigService;
  const service = new ReportsReleaseKeyReminderService(
    releases as unknown as ReportsReleaseService,
    markers as never,
    notifier as unknown as NotifyService,
    config,
  );

  return { service, markers, notifier, rows };
}

describe('ReportsReleaseKeyReminderService', () => {
  it('sends the backup reminder once, remembers it, and does not repeat it on the next pass', async () => {
    const { service, notifier, rows } = make();

    await expect(service.sweep(NOW)).resolves.toBe(1);
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('ЧТО СДЕЛАТЬ'),
      { urgent: false },
    );
    expect(rows.map((row) => row.key).sort()).toEqual([
      'reports-release-key:backup',
      'reports-release-key:seen-enabled',
    ]);

    await expect(
      service.sweep(new Date(NOW.getTime() + 3_600_000)),
    ).resolves.toBe(0);
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('is due again after a quarter even though the process was restarted in between (the state is the database)', async () => {
    const { service, notifier } = make({
      markers: [
        {
          key: 'reports-release-key:seen-enabled',
          at: new Date(NOW.getTime() - 200 * DAY),
        },
        {
          key: 'reports-release-key:backup',
          at: new Date(NOW.getTime() - 91 * DAY),
        },
      ],
    });

    await expect(service.sweep(NOW)).resolves.toBe(1);
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('says signing vanished when it was seen on before — urgently — and does not mark «seen» when it never was on', async () => {
    const vanished = make({
      status: { enabled: false, keyIds: [], invalid: 0 },
      markers: [
        {
          key: 'reports-release-key:seen-enabled',
          at: new Date(NOW.getTime() - 30 * DAY),
        },
      ],
    });

    await expect(vanished.service.sweep(NOW)).resolves.toBe(1);
    expect(vanished.notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('была включена и пропала'),
      { urgent: true },
    );

    const never = make({ status: { enabled: false, keyIds: [], invalid: 0 } });

    await expect(never.service.sweep(NOW)).resolves.toBe(0);
    expect(never.rows).toEqual([]);
  });

  it('is silenced for the routine reminder by REPORTS_RELEASE_KEY_REMINDER=off, but not for a broken key', async () => {
    const routine = make({ off: true });

    await expect(routine.service.sweep(NOW)).resolves.toBe(0);
    expect(routine.notifier.send).not.toHaveBeenCalled();

    const broken = make({
      off: true,
      status: { enabled: true, keyIds: ['7caf9990'], invalid: 1 },
    });

    await expect(broken.service.sweep(NOW)).resolves.toBe(1);
    expect(broken.notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('не читается'),
      { urgent: true },
    );
  });

  it('marks before it sends, so a failing send is not retried every hour, and never throws', async () => {
    const { service, notifier } = make({ send: false });

    await expect(service.sweep(NOW)).resolves.toBe(0);
    await expect(
      service.sweep(new Date(NOW.getTime() + 3_600_000)),
    ).resolves.toBe(0);
    expect(notifier.send).toHaveBeenCalledTimes(1);

    const broken = make();

    broken.markers.find.mockRejectedValueOnce(new Error('db down'));
    await expect(broken.service.sweep(NOW)).resolves.toBe(0);
  });
});
