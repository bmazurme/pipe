import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RestoreDrillReportDto } from './dto/restore-drill.dto';
import { RestoreDrillService } from './restore-drill.service';

const NOW = new Date('2026-12-10T12:00:00Z');

function setup(stored: { id?: number; ranAt: Date; data: object }[] = []) {
  const repo = {
    insert: jest.fn().mockResolvedValue(undefined),
    find: jest.fn().mockResolvedValue(stored),
    delete: jest.fn().mockResolvedValue(undefined),
    createQueryBuilder: jest.fn(),
  };
  const notifier = { send: jest.fn().mockResolvedValue(true) };
  const service = new RestoreDrillService(repo as never, notifier as never);

  return { repo, notifier, service };
}

const good = {
  host: 'mac',
  ok: true,
  backupCreatedAt: '20261208T030000Z',
  restoreSeconds: 80,
  tables: 40,
  rows: 1234,
  counts: { users: 2, jobs: 10 },
  lastMigration: 'AddRestoreDrills1800300000000',
};

describe('RestoreDrillService', () => {
  it('stores a run and prunes the old ones', async () => {
    // 25 runs of the main dump, newest first: the oldest one goes.
    const stored = Array.from({ length: 25 }, (_, n) => ({
      id: n + 1,
      ranAt: new Date(NOW.getTime() - n * 86_400_000),
      data: good,
    }));
    const { repo, service } = setup(stored);

    await service.record(7, good as never, NOW);

    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        ranAt: NOW,
        data: expect.objectContaining({ ok: true, rows: 1234, error: null }),
      }),
    );
    expect(repo.delete).toHaveBeenCalledWith([25]);
  });

  it('keeps only plain table names with whole, non-negative counts', async () => {
    const { repo, service } = setup();

    await service.record(
      7,
      {
        ...good,
        counts: {
          users: 2,
          'x; drop table': 1,
          jobs: -1,
          chats: 1.5,
          ok_table: 4,
        },
      } as never,
      NOW,
    );

    expect(repo.insert.mock.calls[0][0].data.counts).toEqual({
      users: 2,
      ok_table: 4,
    });
  });

  it('stores the files check, keeping only plain names in the sample', async () => {
    const { repo, service } = setup();

    await service.record(
      7,
      {
        ...good,
        uploads: {
          rows: 10,
          found: 7,
          binned: 1,
          mismatched: 0,
          missing: 2,
          sample: [
            'ok-name.zip',
            '../etc/passwd',
            'x'.repeat(90),
            'b.png',
            'c.png',
            'd.png',
          ],
        },
      } as never,
      NOW,
    );

    expect(repo.insert.mock.calls[0][0].data.uploads).toEqual({
      rows: 10,
      found: 7,
      binned: 1,
      mismatched: 0,
      missing: 2,
      sample: ['ok-name.zip', 'b.png', 'c.png'],
    });
  });

  it('stores null when the files were not looked for', async () => {
    const { repo, service } = setup();

    await service.record(7, good as never, NOW);

    expect(repo.insert.mock.calls[0][0].data.uploads).toBeNull();
  });

  it('tells the owner at once about a failed drill, not about a good one', async () => {
    const { notifier, service } = setup([
      {
        ranAt: NOW,
        data: { host: 'mac', ok: false, error: 'checksum mismatch' },
      },
    ]);

    await service.record(
      7,
      { host: 'mac', ok: false, error: 'checksum mismatch' } as never,
      NOW,
    );

    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('checksum mismatch'),
      { urgent: true },
    );

    const quiet = setup([{ ranAt: NOW, data: good }]);

    await quiet.service.record(7, good as never, NOW);

    expect(quiet.notifier.send).not.toHaveBeenCalled();
  });

  it('builds the view from the stored runs', async () => {
    const { service } = setup([
      { ranAt: new Date('2026-12-09T05:00:00Z'), data: good },
    ]);

    const view = await service.view(7, NOW);

    expect(view).toMatchObject({
      status: 'ok',
      counts: { users: 2, jobs: 10 },
      backupAgeHours: 26,
      restoreSeconds: 80,
    });
    expect(view.recent).toHaveLength(1);
    expect(view.recent[0]).toMatchObject({ host: 'mac', ok: true, tables: 40 });
  });

  it('prunes each source on its own, so one that reports often does not push another out', async () => {
    const day = 86_400_000;
    const stored = [
      ...Array.from({ length: 25 }, (_, n) => ({
        id: n + 1,
        ranAt: new Date(NOW.getTime() - n * day),
        data: { ...good, source: 'notes-db' },
      })),
      { id: 100, ranAt: new Date(NOW.getTime() - 200 * day), data: good },
    ];
    const { repo, service } = setup(stored);

    await service.record(7, { ...good, source: 'notes-db' } as never, NOW);

    expect(repo.delete).toHaveBeenCalledWith([25]);
  });

  it('keeps what was restored apart: the main dump in the view itself, every other source under `sources`', async () => {
    const { service } = setup([
      { ranAt: new Date('2026-12-09T05:00:00Z'), data: good },
      {
        ranAt: new Date('2026-12-08T05:00:00Z'),
        data: { ...good, source: 'places', rows: 5, host: 'mac' },
      },
      {
        ranAt: new Date('2026-10-01T05:00:00Z'),
        data: { ...good, source: 'vm' },
      },
    ]);

    const view = await service.view(7, NOW);

    expect(view.status).toBe('ok');
    expect(view.recent).toHaveLength(1);
    expect(view.sources.map((entry) => [entry.source, entry.status])).toEqual([
      ['places', 'ok'],
      ['vm', 'bad'],
    ]);
    expect(view.sources[1].reasons[0]).toContain('не проверялось');
    expect(view.sources[0].recent[0]).toMatchObject({ rows: 5 });
  });

  it('tells about a failed drill of another source by its name, and about a late one at the next check', async () => {
    const failed = {
      ranAt: NOW,
      data: {
        host: 'mac',
        ok: false,
        error: 'dump unreadable',
        source: 'notes-db',
      },
    };
    const { notifier, service } = setup([failed]);

    await service.record(7, failed.data as never, NOW);

    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('«notes-db»'),
      { urgent: true },
    );
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('dump unreadable'),
      { urgent: true },
    );
  });

  it('says a late source even when the main dump is fine', async () => {
    const { notifier, service } = setup([
      { ranAt: new Date('2026-12-09T05:00:00Z'), data: good },
      {
        ranAt: new Date('2026-10-01T05:00:00Z'),
        data: { ...good, source: 'places' },
      },
    ]);

    await service.record(7, good as never, NOW);
    await (
      service as unknown as { alert: (id: number, now: Date) => Promise<void> }
    ).alert(7, NOW);

    expect(notifier.send).toHaveBeenCalledTimes(1);
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('«places»'),
      { urgent: true },
    );
  });

  it('does not repeat the daily reminder before a day has passed', async () => {
    const { repo, service } = setup();

    await service.lateTick();

    expect(repo.createQueryBuilder).not.toHaveBeenCalled();
  });
});

describe('RestoreDrillReportDto', () => {
  const check = (input: object) =>
    validate(plainToInstance(RestoreDrillReportDto, input));

  it('accepts what restore-drill.sh posts', async () => {
    expect(await check(good)).toEqual([]);
    expect(await check({ host: 'mac', ok: false, error: 'boom' })).toEqual([]);
    expect(await check({ ...good, source: 'notes-db' })).toEqual([]);
  });

  it.each([
    [{ ok: true }],
    [{ host: 'mac' }],
    [{ host: 'bad host!', ok: true }],
    [{ host: 'mac', ok: 'yes' }],
    [{ host: 'mac', ok: true, rows: -1 }],
    [{ host: 'mac', ok: true, restoreSeconds: 1e9 }],
    [{ host: 'mac', ok: false, error: 'x'.repeat(501) }],
    [{ host: 'mac', ok: true, source: 'Bad Source!' }],
    [{ host: 'mac', ok: true, source: 'x'.repeat(33) }],
  ])('refuses %j', async (input) => {
    expect((await check(input)).length).toBeGreaterThan(0);
  });
});

describe('RestoreDrillReportDto uploads', () => {
  const errors = (body: object) =>
    validate(plainToInstance(RestoreDrillReportDto, body));
  const uploads = { rows: 10, found: 9, binned: 0, mismatched: 0, missing: 1 };

  it('accepts a files check and a report without one', async () => {
    expect(await errors({ ...good, uploads })).toEqual([]);
    expect(await errors(good)).toEqual([]);
  });

  it('rejects negative or fractional numbers and a long sample', async () => {
    expect(
      (await errors({ ...good, uploads: { ...uploads, missing: -1 } })).length,
    ).toBeGreaterThan(0);
    expect(
      (await errors({ ...good, uploads: { ...uploads, found: 1.5 } })).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await errors({
          ...good,
          uploads: { ...uploads, sample: ['a', 'b', 'c', 'd', 'e', 'f'] },
        })
      ).length,
    ).toBeGreaterThan(0);
  });
});
