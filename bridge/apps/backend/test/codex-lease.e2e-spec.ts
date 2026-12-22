import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { App } from 'supertest/types';

import { AppModule } from '../src/app.module';
import { ChatService } from '../src/chat/chat.service';
import { ChatModel } from '../src/chat/entities/chat.entity';
import { UsersService } from '../src/users/users.service';
import { CodexCredentialsService } from '../src/worker/codex-credentials.service';

const authJson = (refresh: string) =>
  JSON.stringify({ tokens: { access_token: 'a', refresh_token: refresh } });

// Codex sign-ins are leased one run at a time, on the real database: the SQL of the lease, of its lapse, and of the chat claim that offers a
// Codex turn only to a worker that can run it while a sign-in is free.
describe('Codex sign-in leases (e2e)', () => {
  let app: INestApplication<App>;
  let codex: CodexCredentialsService;
  let chats: ChatService;
  let userId: number;
  const newWorker = { id: 999_001, version: '0.3.0' };
  const oldWorker = { id: 999_002, version: '0.2.0' };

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
    codex = app.get(CodexCredentialsService);
    chats = app.get(ChatService);
    userId = (
      await app
        .get(UsersService)
        .create({ email: `e2e-codex-${Date.now()}@ntlstl.test` })
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuses a Codex chat while the account has no sign-in', async () => {
    await expect(
      chats.createChat(userId, { model: ChatModel.Codex }),
    ).rejects.toThrow(/Нет рабочего входа Codex/);
  });

  it('refuses a GPT chat too while the account has no sign-in: GPT runs through Codex, never an API key', async () => {
    await expect(
      chats.createChat(userId, { model: ChatModel.Gpt }),
    ).rejects.toThrow(/Нет рабочего входа Codex/);
  });

  it('leases a sign-in to one run only, frees it on release with the right token, and keeps what the CLI refreshed', async () => {
    const credential = await codex.create(userId, 'e2e', authJson('r1'));

    const first = await codex.acquire(userId, 'job 1', 60_000);

    expect(first).toMatchObject({ credentialId: credential.id });
    expect(JSON.parse(first!.authJson).tokens.refresh_token).toBe('r1');
    expect(await codex.acquire(userId, 'job 2', 60_000)).toBeNull();

    expect(
      await codex.release(userId, credential.id, 'wrong', {
        authJson: authJson('x'),
      }),
    ).toEqual({ released: false });
    expect(await codex.acquire(userId, 'job 2', 60_000)).toBeNull();

    expect(
      await codex.release(userId, credential.id, first!.leaseToken, {
        authJson: authJson('r2'),
      }),
    ).toEqual({ released: true });

    const again = await codex.acquire(userId, 'job 3', 60_000);

    expect(JSON.parse(again!.authJson).tokens.refresh_token).toBe('r2');
    await codex.release(userId, credential.id, again!.leaseToken, {});
  });

  it('lets a lapsed lease go (a worker that died)', async () => {
    const lease = await codex.acquire(userId, 'job 4', 1);

    expect(lease).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const next = await codex.acquire(userId, 'job 5', 60_000);

    expect(next).not.toBeNull();
    await codex.release(userId, next!.credentialId, next!.leaseToken, {});
  });

  it('offers a Codex chat turn only to a new worker, and only while a sign-in is free', async () => {
    const chat = await chats.createChat(userId, { model: ChatModel.Codex });

    await chats.sendMessage(chat.id, userId, 'привет');

    expect(await chats.claim(userId, oldWorker)).toBeNull();

    const held = await codex.acquire(userId, 'job 6', 60_000);

    expect(await chats.claim(userId, newWorker)).toBeNull();

    await codex.release(userId, held!.credentialId, held!.leaseToken, {});

    const turn = await chats.claim(userId, newWorker);

    expect(turn?.chat.id).toBe(chat.id);

    await chats.returnToPending(turn!.message.id);
    expect((await chats.claim(userId, newWorker))?.message.id).toBe(
      turn!.message.id,
    );
  });

  it('offers a GPT chat turn by the same rule as a Codex one: a new worker, a free sign-in', async () => {
    const chat = await chats.createChat(userId, { model: ChatModel.Gpt });

    await chats.sendMessage(chat.id, userId, 'привет, gpt');

    expect(await chats.claim(userId, oldWorker)).toBeNull();

    const held = await codex.acquire(userId, 'job gpt', 60_000);

    expect(await chats.claim(userId, newWorker)).toBeNull();

    await codex.release(userId, held!.credentialId, held!.leaseToken, {});

    const turn = await chats.claim(userId, newWorker);

    expect(turn?.chat.id).toBe(chat.id);
    await chats.returnToPending(turn!.message.id);
  });

  it('a sign-in the CLI reported dead is not leased again', async () => {
    const lease = await codex.acquire(userId, 'job 7', 60_000);

    await codex.release(userId, lease!.credentialId, lease!.leaseToken, {
      failure:
        'Your access token could not be refreshed because your refresh token was already used.',
    });

    expect(await codex.acquire(userId, 'job 8', 60_000)).toBeNull();
    expect(await codex.hasUsable(userId)).toBe(false);
  });
});
