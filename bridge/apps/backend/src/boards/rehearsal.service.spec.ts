import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RehearsalReportDto } from './dto/rehearsal.dto';
import { RehearsalService } from './rehearsal.service';

const NOW = new Date('2026-12-18T12:00:00Z');

function setup(stored: { ranAt: Date; data: object }[] = []) {
  const repo = {
    insert: jest.fn().mockResolvedValue(undefined),
    find: jest
      .fn()
      .mockImplementation((options: { skip?: number }) =>
        Promise.resolve(options.skip ? [{ id: 99 }] : stored),
      ),
    delete: jest.fn().mockResolvedValue(undefined),
    createQueryBuilder: jest.fn(),
  };
  const notifier = { send: jest.fn().mockResolvedValue(true) };
  const service = new RehearsalService(repo as never, notifier as never);

  return { repo, notifier, service };
}

const good = {
  host: 'mac',
  ok: true,
  leader: 'pi',
  direction: 'to-vm',
  seconds: 40,
  checks: [
    { name: 'switch', ok: true, detail: '' },
    { name: 'red-secrets', ok: true, detail: '' },
  ],
};

const refusedReport = {
  ...good,
  ok: false,
  checks: [
    { name: 'switch', ok: false, detail: 'REFUSED: images not pinned' },
    { name: 'red-secrets', ok: true, detail: '' },
  ],
};

describe('RehearsalService', () => {
  it('stores a run, drops the detail of a passed check and prunes the old ones', async () => {
    const { repo, notifier, service } = setup();

    await service.record(7, good as never, NOW);

    expect(repo.insert).toHaveBeenCalledWith({
      userId: 7,
      ranAt: NOW,
      data: expect.objectContaining({
        ok: true,
        direction: 'to-vm',
        checks: [
          { name: 'switch', ok: true, detail: null },
          { name: 'red-secrets', ok: true, detail: null },
        ],
      }),
    });
    expect(repo.delete).toHaveBeenCalledWith([99]);
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('tells a refused rehearsal at once, urgent, with what to do', async () => {
    const stored = [{ ranAt: NOW, data: { ...refusedReport, seconds: 40 } }];
    const { notifier, service } = setup(stored);

    await service.record(7, refusedReport as never, NOW);

    expect(notifier.send).toHaveBeenCalledTimes(1);

    const [text, options] = notifier.send.mock.calls[0] as [
      string,
      { urgent: boolean },
    ];

    expect(text).toContain('images not pinned');
    expect(text).toContain('ЧТО СДЕЛАТЬ');
    expect(options).toEqual({ urgent: true });
  });

  it('view: verdict plus the latest runs', async () => {
    const { service } = setup([
      { ranAt: new Date('2026-12-16T12:00:00Z'), data: good },
    ]);

    const view = await service.view(7, NOW);

    expect(view.status).toBe('ok');
    expect(view.recent).toHaveLength(1);
    expect(view.recent[0]).toEqual(
      expect.objectContaining({
        host: 'mac',
        leader: 'pi',
        direction: 'to-vm',
        seconds: 40,
      }),
    );
  });

  it('lateTick reminds about every user whose rehearsals lapsed, but not within a day of boot', async () => {
    const { repo, notifier, service } = setup([
      {
        ranAt: new Date('2026-11-01T12:00:00Z'),
        data: good,
      },
    ]);
    const getRawMany = jest.fn().mockResolvedValue([{ userId: 7 }]);

    repo.createQueryBuilder.mockReturnValue({
      select: () => ({ getRawMany }),
    });

    await service.lateTick();
    expect(notifier.send).not.toHaveBeenCalled();

    (service as unknown as { lastAlertAt: number }).lastAlertAt =
      Date.now() - 25 * 3_600_000;
    await service.lateTick();

    expect(notifier.send).toHaveBeenCalledTimes(1);
  });
});

describe('RehearsalReportDto', () => {
  async function errors(body: object) {
    return validate(plainToInstance(RehearsalReportDto, body));
  }

  it('accepts what rehearse.sh posts', async () => {
    expect(await errors(good)).toEqual([]);
  });

  it('rejects an unknown leader or direction, too many checks and a bad check name', async () => {
    expect((await errors({ ...good, leader: 'moon' })).length).toBeGreaterThan(
      0,
    );
    expect(
      (await errors({ ...good, direction: 'sideways' })).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await errors({
          ...good,
          checks: Array.from({ length: 11 }, () => ({ name: 'a', ok: true })),
        })
      ).length,
    ).toBeGreaterThan(0);
    expect(
      (await errors({ ...good, checks: [{ name: 'Bad Name!', ok: true }] }))
        .length,
    ).toBeGreaterThan(0);
  });
});
