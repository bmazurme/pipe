import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { strToU8, zipSync } from 'fflate';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { SessionsService } from '../src/auth/sessions.service';
import { totpAt } from '../src/auth/step-up/totp';
import { UsersService } from '../src/users/users.service';
import { VectorForecast } from '../src/vector/entities/vector-forecast.entity';
import { VectorDataService } from '../src/vector/vector-data.service';
import { VectorProfileService } from '../src/vector/vector-profile.service';
import { VectorService } from '../src/vector/vector.service';

// The Vector page's API against the real guards and database: owner-only, the CV upload and what it becomes, the second factor on export and «forget
// everything», and that the text of the evidence is encrypted at rest but comes out in the export.
describe('Vector API (e2e)', () => {
  let app: INestApplication<App>;
  let owner: { accessToken: string; grant?: string };
  let stranger: string;
  // New addresses on every run: the test database is shared and keeps its users.
  const ownerEmail = `e2e-vector-owner-${Date.now()}@ntlstl.test`;
  const strangerEmail = `e2e-vector-stranger-${Date.now()}@ntlstl.test`;

  async function tokenFor(email: string): Promise<string> {
    const user = await app.get(UsersService).create({ email });
    const session = await app
      .get(SessionsService)
      .createSession(user.id, 'jest', '127.0.0.1');

    return app.get(JwtService).sign({ sub: user.id, sessionId: session.id });
  }

  const http = () => request(app.getHttpServer());
  const as = (req: request.Test, token: string = owner.accessToken) =>
    req.set('Authorization', `Bearer ${token}`);
  const upload = (name: string, data: Buffer, token = owner.accessToken) =>
    as(
      http()
        .post('/api/v1/vector/uploads')
        .attach('file', data, { filename: name }),
      token,
    );

  async function waitFor(done: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 50; i += 1) {
      if (await done()) return;

      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    throw new Error('timed out waiting for the profile to be rebuilt');
  }

  beforeAll(async () => {
    process.env.POSTGRES_DB = 'ntlstl-db-test';
    process.env.EMAILS = `${ownerEmail},${strangerEmail}`;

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
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    owner = { accessToken: await tokenFor(ownerEmail) };
    stranger = await tokenFor(strangerEmail);

    // A clean start, with no model asked to refine the profile (the counters are enough here, and no worker is listening).
    await app.get(VectorDataService).forgetAll(false);

    const settings = await app.get(VectorService).settings();

    settings.llmEnabled = false;
    settings.enabled = true;
    await app.get(VectorService).saveSettings(settings);
  });

  afterAll(async () => {
    await app.get(VectorDataService).forgetAll(false);
    delete process.env.EMAILS;
    await app.close();
  });

  it('answers 401 without a session and 403 to anyone but the owner, on every route', async () => {
    const routes: Array<[string, string]> = [
      ['get', '/api/v1/vector/overview'],
      ['get', '/api/v1/vector/backtest'],
      ['get', '/api/v1/vector/skills/technical.backend/evidence'],
      ['put', '/api/v1/vector/skills/technical.backend/level'],
      ['delete', '/api/v1/vector/skills/technical.backend/level'],
      ['patch', '/api/v1/vector/settings'],
      ['post', '/api/v1/vector/uploads'],
      ['delete', '/api/v1/vector/uploads/cv'],
      ['get', '/api/v1/vector/export'],
      ['post', '/api/v1/vector/forget'],
    ];

    // EMAILS lists the stranger as allowed to sign in, but not as the owner (the same as promo's e2e does).
    process.env.EMAILS = ownerEmail;

    for (const [method, path] of routes) {
      await (http() as any)[method](path).expect(401);
      const refused = await as((http() as any)[method](path), stranger);

      expect({ method, path, status: refused.status }).toEqual({
        method,
        path,
        status: 403,
      });
    }
  });

  it('shows the whole taxonomy as «not measured» before there is any data', async () => {
    const res = await as(http().get('/api/v1/vector/overview')).expect(200);

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.dimensions.map((d: { id: string }) => d.id)).toEqual([
      'technical',
      'analytical',
      'sales',
      'industry',
    ]);
    expect(res.body.dimensions[0].level).toBeNull();
    expect(res.body.dimensions[0].skills[0].level).toBeNull();
    expect(res.body.forecast.lines).toEqual([]);
    expect(res.body.sprint).toBeNull();
    expect(res.body.settings.newReposPrivate).toBe(true);
  });

  it('says a backtest is not ready before two forecasts exist', async () => {
    const res = await as(http().get('/api/v1/vector/backtest')).expect(200);

    expect(res.body).toMatchObject({ ready: false, horizons: [] });
  });

  it('compares two forecast runs a quarter apart, read from the real table', async () => {
    const forecasts = app.get(DataSource).getRepository(VectorForecast);
    const DAY = 86_400_000;
    const row = (runAt: Date, over: Partial<VectorForecast>) =>
      forecasts.create({
        runAt,
        snapshotId: null,
        directionsVersion: 1,
        horizon: 1,
        rank: 1,
        directionId: 'tech-lead',
        fit: 0.6,
        coverage: 0.8,
        demand: null,
        momentum: null,
        score: 0.6,
        probability: 0.4,
        method: 'rules',
        scenario: JSON.stringify({
          gaps: [{ skillId: 'technical.infra', have: 1, need: 3 }],
          unknown: [],
          sources: [],
          scenario: null,
        }),
        ...over,
      });
    const then = new Date(Date.now() - 100 * DAY);
    const nowRun = new Date(Date.now() - 1000);

    await forecasts.save([
      row(then, {}),
      row(then, { rank: 2, directionId: 'devops-sre' }),
      row(nowRun, { fit: 0.7 }),
      row(new Date(Date.now() - 50 * DAY), { directionId: 'devops-sre' }),
    ]);

    const res = await as(http().get('/api/v1/vector/backtest')).expect(200);

    expect(res.body).toMatchObject({ ready: true, days: 100 });
    expect(res.body.horizons).toHaveLength(1);
    expect(res.body.horizons[0]).toMatchObject({
      directionName: 'Техлид / архитектор',
      thenProbability: 0.4,
      nowRank: 1,
      nowFit: 0.7,
      verdict: 'held',
    });
    expect(res.body.horizons[0].gaps[0]).toMatchObject({
      skillId: 'technical.infra',
      then: 1,
      need: 3,
      closed: false,
    });
  });

  it('takes a CV, builds the profile from it, and shows the evidence behind a skill', async () => {
    const res = await upload(
      'Резюме.txt',
      Buffer.from('Работал с Docker, Kubernetes и Terraform. Вёл переговоры.'),
    ).expect(201);

    expect(res.body).toMatchObject({ kind: 'cv', documents: ['Резюме.txt'] });
    expect(res.body.skills.map((s: { skillId: string }) => s.skillId)).toEqual(
      expect.arrayContaining(['technical.infra', 'sales.negotiation']),
    );

    // The upload queued the rebuild itself; wait for it instead of racing it.
    await waitFor(async () => {
      const read = await as(http().get('/api/v1/vector/overview'));

      return read.body.dimensions[0].skills.some(
        (skill: { level: number | null }) => skill.level !== null,
      );
    });

    const overview = await as(http().get('/api/v1/vector/overview')).expect(
      200,
    );
    const infra = overview.body.dimensions[0].skills.find(
      (s: { skillId: string }) => s.skillId === 'technical.infra',
    );

    expect(infra.level).toBeGreaterThan(0);
    expect(infra.evidenceCount).toBe(1);
    expect(overview.body.sources).toEqual([
      expect.objectContaining({ key: 'upload:cv', type: 'upload', items: 2 }),
    ]);

    const evidence = await as(
      http().get('/api/v1/vector/skills/technical.infra/evidence'),
    ).expect(200);

    expect(evidence.body[0].text).toContain('docker');
    await as(
      http().get('/api/v1/vector/skills/technical.nope/evidence'),
    ).expect(404);
  });

  it('keeps the text of the evidence encrypted in the database', async () => {
    const rows = await app
      .get(DataSource)
      .query(
        `SELECT "text" FROM vector_evidence WHERE "sourceKey" = 'upload:cv'`,
      );

    expect(rows.length).toBeGreaterThan(0);

    for (const row of rows) {
      expect(row.text).not.toContain('docker');
      expect(row.text).not.toContain('Резюме');
    }
  });

  const skillOf = async (skillId: string) => {
    const read = await as(http().get('/api/v1/vector/overview')).expect(200);

    return read.body.dimensions
      .flatMap((d: { skills: Array<{ skillId: string }> }) => d.skills)
      .find((skill: { skillId: string }) => skill.skillId === skillId);
  };

  it('the owner’s level shows at once, survives a rebuild, and giving it back restores the calculated one', async () => {
    const before = await skillOf('technical.infra');

    expect(before.method).toBe('counters');

    await as(
      http()
        .put('/api/v1/vector/skills/technical.infra/level')
        .send({ level: 1, note: 'только читал про это' }),
    ).expect(204);

    const set = await skillOf('technical.infra');

    expect(set).toMatchObject({
      level: 1,
      method: 'manual',
      note: 'только читал про это',
      evidenceCount: before.evidenceCount,
    });

    // A skill with no evidence at all takes a level too.
    await as(
      http()
        .put('/api/v1/vector/skills/technical.security/level')
        .send({ level: 0 }),
    ).expect(204);
    expect(await skillOf('technical.security')).toMatchObject({
      level: 0,
      method: 'manual',
      evidenceCount: 0,
    });

    // The rebuild that followed keeps both.
    await app.get(VectorProfileService).rebuild(true);
    expect(await skillOf('technical.infra')).toMatchObject({
      level: 1,
      method: 'manual',
    });

    await as(
      http().delete('/api/v1/vector/skills/technical.security/level'),
    ).expect(204);
    await as(
      http().delete('/api/v1/vector/skills/technical.security/level'),
    ).expect(404);
    await as(
      http().delete('/api/v1/vector/skills/technical.infra/level'),
    ).expect(204);

    await waitFor(async () => {
      const again = await skillOf('technical.infra');

      return again.method === 'counters';
    });
    expect(await skillOf('technical.security')).toMatchObject({
      level: null,
    });
  });

  it('refuses a level outside 0..5, a note that is too long and a skill that does not exist', async () => {
    const put = (skill: string, body: object) =>
      as(http().put(`/api/v1/vector/skills/${skill}/level`).send(body));

    await put('technical.infra', { level: 6 }).expect(400);
    await put('technical.infra', { level: -1 }).expect(400);
    await put('technical.infra', { level: 2.5 }).expect(400);
    await put('technical.infra', { level: 2, note: 'x'.repeat(301) }).expect(
      400,
    );
    await put('technical.nope', { level: 2 }).expect(404);
    await as(
      http().delete('/api/v1/vector/skills/technical.nope/level'),
    ).expect(404);
  });

  it('changes the settings the page owns, validates them, and leaves the private-repositories switch alone', async () => {
    const patch = (body: object) =>
      as(http().patch('/api/v1/vector/settings').send(body));

    await patch({
      questionsPerDay: 3,
      questionFromHour: 9,
      questionToHour: 21,
      sprintWeekday: 5,
      sprintHour: 18,
      sprintItems: 5,
      models: ['gpt', 'haiku'],
      timezone: 'Europe/Berlin',
      newReposPrivate: false,
    }).expect(204);

    const read = await as(http().get('/api/v1/vector/overview')).expect(200);

    expect(read.body.settings).toMatchObject({
      questionsPerDay: 3,
      questionFromHour: 9,
      questionToHour: 21,
      sprintWeekday: 5,
      sprintHour: 18,
      sprintItems: 5,
      models: ['gpt', 'haiku'],
      timezone: 'Europe/Berlin',
      newReposPrivate: true,
    });

    await patch({ questionsPerDay: 6 }).expect(400);
    await patch({ sprintItems: 1 }).expect(400);
    await patch({ sprintWeekday: 8 }).expect(400);
    await patch({ sprintHour: 22 }).expect(400);
    await patch({ models: ['gpt', 'gpt'] }).expect(400);
    await patch({ models: ['llama'] }).expect(400);
    await patch({ timezone: 'Mars/Olympus' }).expect(400);
    await patch({ questionFromHour: 21 }).expect(400);

    const unchanged = await as(http().get('/api/v1/vector/overview')).expect(
      200,
    );

    expect(unchanged.body.settings.questionFromHour).toBe(9);

    // Put it back for the tests that follow.
    await patch({
      questionsPerDay: 2,
      questionFromHour: 10,
      questionToHour: 20,
      sprintWeekday: 1,
      sprintHour: 9,
      sprintItems: 4,
      models: ['haiku', 'deepseek'],
      timezone: 'Europe/Moscow',
    }).expect(204);
  });

  it('replaces a CV with the next one, and reads a LinkedIn archive next to it', async () => {
    await upload('cv2.txt', Buffer.from('Только SQL и PostgreSQL')).expect(201);

    const zip = Buffer.from(
      zipSync({
        'Skills.csv': strToU8('Name\nGo\nReact\n'),
        'Positions.csv': strToU8(
          'Company Name,Title,Description,Location,Started On,Finished On\nAcme,Менеджер по продажам,Воронка в amoCRM,,Jan 2019,Jan 2022\n',
        ),
      }),
    );
    const linkedin = await upload('export.zip', zip).expect(201);

    expect(linkedin.body.kind).toBe('linkedin');
    expect(linkedin.body.documents.sort()).toEqual([
      'Positions.csv',
      'Skills.csv',
    ]);

    const sources = await as(http().get('/api/v1/vector/overview')).expect(200);

    expect(sources.body.sources.map((s: { key: string }) => s.key)).toEqual([
      'upload:cv',
      'upload:linkedin',
    ]);

    const infra = await as(
      http().get('/api/v1/vector/skills/technical.infra/evidence'),
    ).expect(200);

    // The first CV is gone, not added to.
    expect(infra.body).toEqual([]);
  });

  it('says why a file is refused, and keeps what is stored', async () => {
    const pdf = await upload('cv.pdf', Buffer.from('%PDF-1.7 x')).expect(415);

    expect(pdf.body.message).toContain('PDF');

    await upload('empty.txt', Buffer.from('Люблю гулять')).expect(400);
    await upload('big.txt', Buffer.alloc(10 * 1024 * 1024 + 1, 97)).expect(413);
    await as(http().post('/api/v1/vector/uploads')).expect(400);

    const overview = await as(http().get('/api/v1/vector/overview')).expect(
      200,
    );

    expect(overview.body.sources).toHaveLength(2);
  });

  it('puts export, forget and deleting an upload behind the second factor once it is on', async () => {
    const setup = await as(http().post('/api/v1/auth/2fa/setup')).expect(201);

    await as(
      http()
        .post('/api/v1/auth/2fa/enable')
        .send({ code: totpAt(setup.body.secret, Date.now()) }),
    ).expect(200);

    for (const [method, path] of [
      ['get', '/api/v1/vector/export'],
      ['post', '/api/v1/vector/forget'],
      ['delete', '/api/v1/vector/uploads/cv'],
    ]) {
      const res = await as(
        (http() as any)[method](path).send({ confirm: 'forget' }),
      );

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('STEP_UP_REQUIRED');
    }

    const verify = await as(
      http()
        .post('/api/v1/auth/2fa/verify')
        .send({ code: totpAt(setup.body.secret, Date.now() + 30_000) }),
    ).expect(200);

    owner.grant = verify.body.token as string;
  });

  it('exports everything in clear, with a grant', async () => {
    await as(
      http()
        .put('/api/v1/vector/skills/technical.security/level')
        .send({ level: 3, note: 'свой уровень' }),
    ).expect(204);

    const res = await as(
      http().get('/api/v1/vector/export').set('X-Step-Up', owner.grant!),
    ).expect(200);

    expect(res.headers['content-disposition']).toContain('vector-export.json');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.skills.length).toBeGreaterThan(0);
    expect(res.body.skillOverrides).toEqual([
      expect.objectContaining({
        skillId: 'technical.security',
        level: 3,
        note: 'свой уровень',
      }),
    ]);
    expect(JSON.stringify(res.body.evidence)).toContain('sql');
    expect(res.body.settings).toEqual(
      expect.objectContaining({ newReposPrivate: true }),
    );
  });

  it('deletes one kind of upload with a grant, and 404 the second time', async () => {
    await as(
      http().delete('/api/v1/vector/uploads/cv').set('X-Step-Up', owner.grant!),
    ).expect(204);
    await as(
      http().delete('/api/v1/vector/uploads/cv').set('X-Step-Up', owner.grant!),
    ).expect(404);
    await as(
      http()
        .delete('/api/v1/vector/uploads/other')
        .set('X-Step-Up', owner.grant!),
    ).expect(400);
  });

  it('does nothing without the confirm word, even with a grant', async () => {
    await as(
      http()
        .post('/api/v1/vector/forget')
        .set('X-Step-Up', owner.grant!)
        .send({}),
    ).expect(400);
    await as(
      http()
        .post('/api/v1/vector/forget')
        .set('X-Step-Up', owner.grant!)
        .send({ confirm: 'yes' }),
    ).expect(400);

    const overview = await as(http().get('/api/v1/vector/overview')).expect(
      200,
    );

    expect(overview.body.sources.length).toBeGreaterThan(0);
  });

  it('forgets everything with a grant, counts what went and switches the module off', async () => {
    const res = await as(
      http()
        .post('/api/v1/vector/forget')
        .set('X-Step-Up', owner.grant!)
        .send({ confirm: 'forget' }),
    ).expect(200);

    expect(res.body.disabled).toBe(true);
    expect(
      res.body.removed.find(
        (r: { what: string }) => r.what === 'доказательства',
      ).count,
    ).toBeGreaterThan(0);
    expect(res.body.notes.join(' ')).toContain('/vector_on');

    const overview = await as(http().get('/api/v1/vector/overview')).expect(
      200,
    );

    expect(overview.body.sources).toEqual([]);
    expect(overview.body.dimensions[0].level).toBeNull();
    expect(overview.body.settings.enabled).toBe(false);

    const exported = await as(
      http().get('/api/v1/vector/export').set('X-Step-Up', owner.grant!),
    ).expect(200);

    expect(exported.body.evidence).toEqual([]);
    expect(exported.body.skills).toEqual([]);
    expect(exported.body.skillOverrides).toEqual([]);
  });
});
