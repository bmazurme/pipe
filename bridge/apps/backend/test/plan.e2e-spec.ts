import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AppModule } from '../src/app.module';
import { SessionsService } from '../src/auth/sessions.service';
import {
  ImproveRun,
  ImproveRunStatus,
} from '../src/improve/entities/improve-run.entity';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { UsersService } from '../src/users/users.service';

// A13: the plan of a large task — the switch is the owner's, and the owner's yes or no is refused for a run that is not waiting for it.
describe('Plan before the run (e2e)', () => {
  let app: INestApplication<App>;
  const ownerEmail = `e2e-plan-owner-${Date.now()}@ntlstl.test`;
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
      `e2e-plan-stranger-${Date.now()}@ntlstl.test`,
    );
  });

  afterAll(async () => {
    delete process.env.EMAILS;
    await app.close();
  });

  const settings = (token: string) =>
    http()
      .get('/api/v1/improve/settings')
      .set('Authorization', `Bearer ${token}`);

  it('is off until the owner switches it on, and the switch is saved', async () => {
    expect((await settings(ownerToken).expect(200)).body.planBeforeRun).toBe(
      false,
    );

    const saved = await http()
      .put('/api/v1/improve/settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ planBeforeRun: true })
      .expect(200);

    expect(saved.body.planBeforeRun).toBe(true);
    expect((await settings(ownerToken).expect(200)).body.planBeforeRun).toBe(
      true,
    );

    // Saving another switch leaves it alone.
    await http()
      .put('/api/v1/improve/settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ autoRepairCi: false })
      .expect(200);
    expect((await settings(ownerToken).expect(200)).body.planBeforeRun).toBe(
      true,
    );

    await settings(strangerToken).expect(403);
  });

  it('refuses a yes or a no for a run that is not waiting for a plan, and for a run that is not there', async () => {
    const runs: Repository<ImproveRun> = app.get(
      getRepositoryToken(ImproveRun),
    );
    const run = await runs.save(
      runs.create({
        userId: 1,
        kind: 'issue',
        issueNumber: 990001,
        issueTitle: 'e2e plan',
        model: 'sonnet',
        trigger: 'manual',
        status: ImproveRunStatus.Running,
      }),
    );
    const post = (path: string, token = ownerToken) =>
      http().post(path).set('Authorization', `Bearer ${token}`);

    await post(`/api/v1/improve/runs/${run.id}/plan/approve`).expect(409);
    await post(`/api/v1/improve/runs/${run.id}/plan/reject`).expect(409);
    await post('/api/v1/improve/runs/999999999/plan/approve').expect(404);
    await post(
      `/api/v1/improve/runs/${run.id}/plan/approve`,
      strangerToken,
    ).expect(403);
    await http()
      .post(`/api/v1/improve/runs/${run.id}/plan/approve`)
      .expect(401);

    expect((await runs.findOneByOrFail({ id: run.id })).status).toBe(
      ImproveRunStatus.Running,
    );
  });

  it('a no for a run that waits for a plan closes it, and the plan stays on the run', async () => {
    const runs: Repository<ImproveRun> = app.get(
      getRepositoryToken(ImproveRun),
    );
    const run = await runs.save(
      runs.create({
        userId: 1,
        kind: 'issue',
        issueNumber: 990002,
        issueTitle: 'e2e plan 2',
        model: 'sonnet',
        trigger: 'manual',
        status: ImproveRunStatus.AwaitingPlan,
        plan: {
          summary: 'S',
          steps: [{ title: 'T', files: [], check: '' }],
          risks: [],
          clarifications: '',
        },
      }),
    );

    const res = await http()
      .post(`/api/v1/improve/runs/${run.id}/plan/reject`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(201);

    expect(res.body).toMatchObject({
      status: 'cancelled',
      note: 'План отклонён владельцем — работа не начиналась',
    });
    expect((await runs.findOneByOrFail({ id: run.id })).plan?.summary).toBe(
      'S',
    );
  });
});
