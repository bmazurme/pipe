import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AppModule } from '../src/app.module';
import { leaderGate } from '../src/leader/leader-state';
import { LeaderService } from '../src/leader/leader.service';

// R8: the site that was replaced stops (CLOUD-FIRST-PLAN §5.3, Stage 5's acceptance «TXT says pi → this instance is 503 within 30 s»).
describe('Leader (e2e)', () => {
  let app: INestApplication<App>;
  let leader: LeaderService;
  const env = {
    site: process.env.SITE_ID,
    enforce: process.env.LEADER_ENFORCE,
  };

  beforeAll(async () => {
    process.env.POSTGRES_DB = 'ntlstl-db-test';
    process.env.SITE_ID = 'vm';
    process.env.LEADER_ENFORCE = 'on';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    leader = app.get(LeaderService);
    // The tests bump the term in the database as `promote` would.
  });

  afterAll(async () => {
    leaderGate.setFenced(false);
    if (env.site === undefined) delete process.env.SITE_ID;
    else process.env.SITE_ID = env.site;
    if (env.enforce === undefined) delete process.env.LEADER_ENFORCE;
    else process.env.LEADER_ENFORCE = env.enforce;
    await app.close();
  });

  it('leads while nobody holds a higher epoch: 200, the site named in a header', async () => {
    leader.readTxt = async () => [];
    await leader.check();

    const response = await request(app.getHttpServer()).get(
      '/api/v1/health/leader',
    );

    expect(response.status).toBe(200);
    expect(response.headers['x-pipe-site']).toBe('vm');
    expect(response.body).toMatchObject({
      site: 'vm',
      enforce: true,
      leader: true,
      superseded: false,
    });
  });

  it('once the record says pi holds a higher epoch: /health/leader is 503, a write is 503, a read and the readiness check still answer', async () => {
    const own = leader.status().epoch;

    leader.readTxt = async () => [
      `epoch=${own + 1};site=pi;ts=2026-12-02T10:00:00Z`,
    ];
    await leader.check();

    const server = app.getHttpServer();
    const gate = await request(server).get('/api/v1/health/leader');

    expect(gate.status).toBe(503);
    expect(gate.body).toMatchObject({
      leader: false,
      superseded: true,
      record: { epoch: own + 1, site: 'pi' },
    });
    expect((await request(server).post('/api/v1/auth/logout')).status).toBe(
      503,
    );
    expect((await request(server).get('/api/v1/health')).status).toBe(200);
    expect((await request(server).get('/')).status).toBe(200);
  });

  it('acts again when the record falls back to this site’s own term', async () => {
    leader.readTxt = async () => [`epoch=${leader.status().epoch};site=vm`];
    await leader.check();

    expect(
      (await request(app.getHttpServer()).get('/api/v1/health/leader')).status,
    ).toBe(200);
  });
});
