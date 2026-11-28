import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AppModule } from '../src/app.module';
import { SessionsService } from '../src/auth/sessions.service';
import { SecurityEvent } from '../src/security/entities/security-event.entity';
import { SecurityEventsService } from '../src/security/security-events.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { UsersService } from '../src/users/users.service';

// S10: the security journal, through the real stack — sign-ins, keys and the burst alarm are written, and only the owner reads them.
describe('Security journal (e2e)', () => {
  let app: INestApplication<App>;
  const ownerEmail = `e2e-security-owner-${Date.now()}@ntlstl.test`;
  let ownerToken: string;
  let strangerToken: string;
  const http = () => request(app.getHttpServer());

  async function session(email: string) {
    const user = await app.get(UsersService).create({ email });
    const s = await app
      .get(SessionsService)
      .createSession(user.id, 'jest', '127.0.0.1');

    return app.get(JwtService).sign({ sub: user.id, sessionId: s.id });
  }

  beforeAll(async () => {
    process.env.POSTGRES_DB = 'ntlstl-db-test';
    process.env.EMAILS = ownerEmail;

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
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    ownerToken = await session(ownerEmail);
    strangerToken = await session(
      `e2e-security-stranger-${Date.now()}@ntlstl.test`,
    );
  });

  afterAll(async () => {
    delete process.env.EMAILS;
    await app.close();
  });

  const stamp = Date.now();
  const keyName = `security-e2e-key-${stamp}`;
  const events = () =>
    app.get<Repository<SecurityEvent>>(getRepositoryToken(SecurityEvent));
  const get = (path: string, token = ownerToken) =>
    http().get(path).set('Authorization', `Bearer ${token}`);

  it('writes a sign-in, and a sign-in from somewhere new is a new device', async () => {
    const user = await app
      .get(UsersService)
      .create({ email: `e2e-sec-user-${Date.now()}@ntlstl.test` });
    const sessions = app.get(SessionsService);

    await sessions.createSession(user.id, 'UA-home', '203.0.113.10');
    await sessions.createSession(user.id, 'UA-home', '203.0.113.10');
    await sessions.createSession(user.id, 'UA-away', '198.51.100.77');
    await new Promise((resolve) => setTimeout(resolve, 300));

    const rows = await events().find({
      where: { userId: user.id },
      order: { id: 'ASC' },
    });

    expect(rows.map((row) => row.kind)).toEqual([
      'login',
      'login',
      'login.new_device',
    ]);
    expect(rows[2]).toMatchObject({
      severity: 'notice',
      ip: '198.51.100.77',
      userAgent: 'UA-away',
    });
  });

  it('writes a key made over HTTP, with where it came from, and never the token', async () => {
    const created = await http()
      .post('/api/v1/auth/api-keys')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('User-Agent', 'e2e-agent/1.0')
      .send({ name: keyName })
      .expect(201);

    await new Promise((resolve) => setTimeout(resolve, 300));

    const row = await events().findOneOrFail({
      where: { kind: 'key.created', subject: keyName },
    });

    expect(row.userAgent).toBe('e2e-agent/1.0');
    expect(row.ip).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain(created.body.token);

    await http()
      .delete(`/api/v1/auth/api-keys/${created.body.id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(
      await events().count({
        where: { kind: 'key.revoked', subject: keyName },
      }),
    ).toBe(1);
  });

  it('writes a key that does not work once, however often it is tried', async () => {
    const tag = String(stamp % 10000).padStart(4, '0');
    const dead = `brk_${tag}deadkeydeadkeydeadkey`;

    for (let i = 0; i < 3; i++) {
      await http().get('/api/v1/storage').set('X-Api-Key', dead).expect(401);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(
      await events().count({
        where: { kind: 'key.rejected', detail: `brk_${tag}…` },
      }),
    ).toBe(1);
  });

  it('raises one alarm when refused sign-ins pile up', async () => {
    const before = await events().count({ where: { kind: 'burst' } });

    for (let i = 0; i < 6; i++) {
      await app.get(SecurityEventsService).store({
        kind: 'login.denied',
        subject: 'вход через github',
        detail: 'not-allowed',
        ip: '198.51.100.5',
      });
    }

    expect(await events().count({ where: { kind: 'burst' } })).toBe(before + 1);
  });

  it('is read by the owner only, newest first, filtered and summarised', async () => {
    const list = await get(
      '/api/v1/security/events?days=1&kind=login.denied',
    ).expect(200);

    expect(list.body.length).toBeGreaterThanOrEqual(6);
    expect(
      list.body.every((row: { kind: string }) => row.kind === 'login.denied'),
    ).toBe(true);

    const ids = list.body.map((row: { id: number }) => row.id);

    expect(ids).toEqual([...ids].sort((a, b) => b - a));

    const alerts = await get(
      '/api/v1/security/events?severity=alert&days=1',
    ).expect(200);

    expect(
      alerts.body.some((row: { kind: string }) => row.kind === 'burst'),
    ).toBe(true);

    const summary = await get('/api/v1/security/summary?days=1').expect(200);

    expect(summary.body.byKind['login.denied']).toBeGreaterThanOrEqual(6);
    expect(summary.body.bySeverity.alert).toBeGreaterThanOrEqual(1);
    expect(summary.body.lastAlertAt).toBeTruthy();

    await get('/api/v1/security/events', strangerToken).expect(403);
    await get('/api/v1/security/summary', strangerToken).expect(403);
    await http().get('/api/v1/security/events').expect(401);
    await get('/api/v1/security/events?kind=nope').expect(400);
    await get('/api/v1/security/events?days=9999').expect(400);
  });
});
