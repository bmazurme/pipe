import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { App } from 'supertest/types';
import { Repository } from 'typeorm';

import { AppModule } from '../src/app.module';
import { LinkProbe } from '../src/links/entities/link-probe.entity';
import { LinksService } from '../src/links/links.service';

// A vantage point's probes are written with one upsert: on the real database the statement has to be valid, keep "since when" for an
// unchanged result, restart it for a changed one, and survive two first reports of the same new channel arriving together.
describe('Link probes ingest (e2e)', () => {
  let app: INestApplication<App>;
  let probes: Repository<LinkProbe>;
  const vantage = `e2e-links-${Date.now()}`;
  const T1 = new Date('2026-11-11T10:00:00Z');
  const T2 = new Date('2026-11-11T10:01:00Z');
  const T3 = new Date('2026-11-11T10:02:00Z');
  const rows = () =>
    probes.find({ where: { vantage }, order: { channelKey: 'ASC' } });

  beforeAll(async () => {
    process.env.POSTGRES_DB = 'ntlstl-db-test';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ThrottlerStorage)
      .useValue({
        increment: async () => ({
          totalHits: 1,
          timeToExpire: 60,
          isBlocked: false,
          timeToBlockExpire: 0,
        }),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    probes = app.get<Repository<LinkProbe>>(getRepositoryToken(LinkProbe));
  });

  afterAll(async () => {
    await probes.delete({ vantage });
    await app.close();
  });

  it('inserts a first report, then keeps "since when" for an equal result and restarts it for a changed one', async () => {
    const links = app.get(LinksService);

    await links.ingest(
      vantage,
      [
        { key: 'a:443', result: 'ok', tcpMs: 20, tlsMs: 40 },
        { key: 'b:443', result: 'ok', tcpMs: 21 },
      ],
      T1,
    );
    await links.ingest(
      vantage,
      [
        { key: 'a:443', result: 'ok', tcpMs: 25, tlsMs: 50 },
        { key: 'b:443', result: 'tcp_timeout', detail: 'ETIMEDOUT' },
      ],
      T2,
    );

    const [a, b] = await rows();

    expect(a).toMatchObject({
      channelKey: 'a:443',
      result: 'ok',
      tcpMs: 25,
      tlsMs: 50,
      detail: null,
    });
    expect(a.probedAt).toEqual(T2);
    expect(a.changedAt).toEqual(T1);
    expect(b).toMatchObject({
      channelKey: 'b:443',
      result: 'tcp_timeout',
      tcpMs: null,
      tlsMs: null,
      detail: 'ETIMEDOUT',
    });
    expect(b.probedAt).toEqual(T2);
    expect(b.changedAt).toEqual(T2);
    expect(await rows()).toHaveLength(2);
  });

  it('takes the last entry of a channel named twice in one report', async () => {
    await app.get(LinksService).ingest(
      vantage,
      [
        { key: 'a:443', result: 'ok' },
        { key: 'a:443', result: 'tls_timeout', detail: 'late' },
      ],
      T3,
    );

    const [a] = await rows();

    expect(a).toMatchObject({
      channelKey: 'a:443',
      result: 'tls_timeout',
      detail: 'late',
    });
    expect(a.changedAt).toEqual(T3);
  });

  it('survives two first reports of the same new channel arriving together', async () => {
    const links = app.get(LinksService);
    const report = [{ key: 'new:443', result: 'ok' as const, tcpMs: 5 }];

    await expect(
      Promise.all([
        links.ingest(vantage, report, T1),
        links.ingest(vantage, report, T2),
        links.ingest(vantage, report, T3),
      ]),
    ).resolves.toBeDefined();

    const created = (await rows()).filter(
      (row) => row.channelKey === 'new:443',
    );

    expect(created).toHaveLength(1);
    expect(created[0].result).toBe('ok');
  });
});
