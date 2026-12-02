import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ThrottlerStorage } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { App } from 'supertest/types';
import { Repository } from 'typeorm';

import { AppModule } from '../src/app.module';
import { SessionsService } from '../src/auth/sessions.service';
import { ImproveOutcome } from '../src/improve/entities/improve-outcome.entity';
import {
  ImproveRun,
  ImproveRunStatus,
} from '../src/improve/entities/improve-run.entity';
import { UsersService } from '../src/users/users.service';

// A5: what the owner does with the analysis proposals, and the one-click reason for a pull request closed without a merge — on a real database.
describe('Proposal decisions and close reasons (e2e)', () => {
  let app: INestApplication<App>;
  const ownerEmail = `e2e-decide-owner-${Date.now()}@ntlstl.test`;
  let ownerToken: string;
  let strangerToken: string;
  let ownerId: number;
  const http = () => request(app.getHttpServer());

  async function session(email: string) {
    const user = await app.get(UsersService).create({ email });
    const s = await app
      .get(SessionsService)
      .createSession(user.id, 'jest', '127.0.0.1');

    return {
      id: user.id,
      token: app.get(JwtService).sign({ sub: user.id, sessionId: s.id }),
    };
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

    const owner = await session(ownerEmail);

    ownerId = owner.id;
    ownerToken = owner.token;
    strangerToken = (
      await session(`e2e-decide-stranger-${Date.now()}@ntlstl.test`)
    ).token;

    const runs: Repository<ImproveRun> = app.get(
      getRepositoryToken(ImproveRun),
    );
    const outcomes: Repository<ImproveOutcome> = app.get(
      getRepositoryToken(ImproveOutcome),
    );
    const now = new Date();

    await runs.save(
      runs.create({
        userId: ownerId,
        kind: 'analysis',
        issueTitle: 'Analysis',
        model: 'haiku',
        status: ImproveRunStatus.Analyzed,
        result: JSON.stringify({
          categories: ['security', 'tests'],
          autoCreate: false,
          items: [
            { category: 'security', title: 'a', issueNumber: 11 },
            {
              category: 'security',
              title: 'b',
              declined: { reason: 'too-small', at: now.toISOString() },
            },
            {
              category: 'security',
              title: 'c',
              declined: { reason: 'wrong', at: now.toISOString() },
            },
            { category: 'tests', title: 'd' },
          ],
        }),
      }),
    );

    const source = await runs.save(
      runs.create({
        userId: ownerId,
        kind: 'issue',
        issueNumber: 11,
        issueTitle: 'Cache the list',
        model: 'haiku',
        status: ImproveRunStatus.PrOpen,
      }),
    );

    const outcome = (prNumber: number, state: 'closed' | 'merged') =>
      outcomes.save(
        outcomes.create({
          userId: ownerId,
          prNumber,
          runId: source.id,
          model: 'haiku',
          tier: 2,
          state,
          firstCi: 'success',
          ciRepairs: 0,
          costUsd: 0.1,
          openedAt: now,
          mergedAt: state === 'merged' ? now : null,
          closedAt: now,
          escalatedFrom: null,
          reverted: false,
          checkedAt: now,
        }),
      );

    await outcome(910_001, 'closed');
    await outcome(910_002, 'merged');
  });

  afterAll(async () => {
    delete process.env.EMAILS;
    await app.close();
  });

  const closeReasonUrl = (prNumber: number) =>
    `/api/v1/improve/quality/prs/${prNumber}/close-reason`;

  it('counts the proposals by direction with the reasons given, and lists the closed pull request with its issue title', async () => {
    const res = await http()
      .get('/api/v1/improve/quality/proposals')
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);

    expect(res.body.proposals).toMatchObject({
      made: 4,
      accepted: 1,
      declined: 2,
      pending: 1,
    });
    expect(res.body.proposals.byCategory[0]).toMatchObject({
      category: 'security',
      made: 3,
      declined: 2,
    });
    expect(res.body.proposals.byCategory[0].declinedByReason).toMatchObject({
      'too-small': 1,
      wrong: 1,
    });
    expect(res.body.closed.total).toBe(1);
    expect(res.body.closed.recent).toEqual([
      expect.objectContaining({
        prNumber: 910_001,
        title: 'Cache the list',
        reason: null,
      }),
    ]);
  });

  it("keeps the owner's figures from a stranger: a stranger is refused", async () => {
    await http()
      .get('/api/v1/improve/quality/proposals')
      .set('Authorization', `Bearer ${strangerToken}`)
      .expect(403);
    await http()
      .post(closeReasonUrl(910_001))
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ reason: 'wrong' })
      .expect(403);
  });

  it('one click names the reason, the figures show it, and DELETE takes it back', async () => {
    await http()
      .post(closeReasonUrl(910_001))
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ reason: 'duplicate' })
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          prNumber: 910_001,
          title: 'Cache the list',
          reason: 'duplicate',
        });
      });

    const named = await http()
      .get('/api/v1/improve/quality/proposals')
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);

    expect(named.body.closed).toMatchObject({ total: 1, withReason: 1 });
    expect(named.body.closed.byReason.duplicate).toBe(1);

    await http()
      .delete(closeReasonUrl(910_001))
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);

    const cleared = await http()
      .get('/api/v1/improve/quality/proposals')
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);

    expect(cleared.body.closed.withReason).toBe(0);
  });

  it('refuses a reason that is not one of the five, a merged pull request, and one that does not exist', async () => {
    await http()
      .post(closeReasonUrl(910_001))
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ reason: 'because' })
      .expect(400);
    await http()
      .post(closeReasonUrl(910_002))
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ reason: 'wrong' })
      .expect(409);
    await http()
      .post(closeReasonUrl(999_999))
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ reason: 'wrong' })
      .expect(404);
  });
});
