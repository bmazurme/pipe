import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AppModule } from '../src/app.module';
import { SessionsService } from '../src/auth/sessions.service';
import { NotifyService } from '../src/telegram/notify.service';
import { UsersService } from '../src/users/users.service';

// The relay of infrastructure alerts (notify-telegram on the boards and the VM) is served by the core's alert-relay module now (CORE-SPLIT D4):
// the same route, the same guard (the owner's boards key) as when it lived in `boards`.
describe('Alert relay (e2e)', () => {
  let app: INestApplication<App>;
  const ownerEmail = `e2e-alert-owner-${Date.now()}@ntlstl.test`;
  let ownerToken: string;
  let strangerToken: string;
  let boardsKey: string;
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
    boardsKey = (
      await http()
        .post('/api/v1/auth/api-keys')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ name: 'boards', scope: 'boards' })
        .expect(201)
    ).body.token as string;
    strangerToken = await session(
      `e2e-alert-stranger-${Date.now()}@ntlstl.test`,
    );
  });

  afterAll(async () => {
    delete process.env.EMAILS;
    await app.close();
  });

  it("relays a machine's alert with the owner's boards key", async () => {
    const send = jest
      .spyOn(app.get(NotifyService), 'send')
      .mockResolvedValue(true);

    const res = await http()
      .post('/api/v1/boards/agent/alert')
      .set('X-Api-Key', boardsKey)
      .send({ host: 'ubuntu-white', text: 'backup failed', urgent: true })
      .expect(200);

    expect(res.body).toEqual({ delivered: true });
    expect(send).toHaveBeenCalledWith('📟 ubuntu-white: backup failed', {
      urgent: true,
    });
    send.mockRestore();
  });

  it('refuses a caller without a key, another account, and a malformed host', async () => {
    await http()
      .post('/api/v1/boards/agent/alert')
      .send({ host: 'h', text: 'x' })
      .expect(401);
    await http()
      .post('/api/v1/boards/agent/alert')
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ host: 'h', text: 'x' })
      .expect(403);
    await http()
      .post('/api/v1/boards/agent/alert')
      .set('X-Api-Key', boardsKey)
      .send({ host: 'bad host!', text: 'x' })
      .expect(400);
  });
});
