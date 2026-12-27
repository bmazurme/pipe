import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { SessionsService } from '../src/auth/sessions.service';
import { UsersService } from '../src/users/users.service';

// The Income page's API against the real guards and database (INCOME-PLAN.md, stage 1): owner-only, the settings' defaults and changes, the module's
// own dictionary and the check of what a model would see, the notes.
describe('Income API (e2e)', () => {
  let app: INestApplication<App>;
  let owner: string;
  let stranger: string;
  const ownerEmail = `e2e-income-owner-${Date.now()}@ntlstl.test`;
  const strangerEmail = `e2e-income-stranger-${Date.now()}@ntlstl.test`;

  async function tokenFor(email: string): Promise<string> {
    const user = await app.get(UsersService).create({ email });
    const session = await app
      .get(SessionsService)
      .createSession(user.id, 'jest', '127.0.0.1');

    return app.get(JwtService).sign({ sub: user.id, sessionId: session.id });
  }

  const http = () => request(app.getHttpServer());
  const as = (req: request.Test, token: string = owner) =>
    req.set('Authorization', `Bearer ${token}`);

  async function clean(): Promise<void> {
    const db = app.get(DataSource);

    await db.query('DELETE FROM "income_market_jobs"');
    await db.query('DELETE FROM "income_grants"');
    await db.query('DELETE FROM "income_sources"');
    await db.query('DELETE FROM "income_ideas"');
    await db.query('DELETE FROM "income_llm_usage"');
    await db.query('DELETE FROM "income_assets"');
    await db.query('DELETE FROM "income_notes"');
    await db.query('DELETE FROM "income_dictionary"');
    await db.query('DELETE FROM "income_settings"');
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

    owner = await tokenFor(ownerEmail);
    stranger = await tokenFor(strangerEmail);
    await clean();
  });

  afterAll(async () => {
    await clean();
    delete process.env.EMAILS;
    await app.close();
  });

  it('answers 401 without a session and 403 to anyone but the owner, on every route', async () => {
    const routes: Array<[string, string]> = [
      ['get', '/api/v1/income/overview'],
      ['patch', '/api/v1/income/settings'],
      ['post', '/api/v1/income/dictionary'],
      ['patch', '/api/v1/income/dictionary/1'],
      ['delete', '/api/v1/income/dictionary/1'],
      ['post', '/api/v1/income/notes'],
      ['delete', '/api/v1/income/notes/1'],
      ['post', '/api/v1/income/check'],
      ['get', '/api/v1/income/profile'],
      ['post', '/api/v1/income/assets'],
      ['patch', '/api/v1/income/assets/1'],
      ['delete', '/api/v1/income/assets/1'],
      ['post', '/api/v1/income/assets/import-github'],
      ['get', '/api/v1/income/ideas'],
      ['post', '/api/v1/income/ideas/generate'],
      ['patch', '/api/v1/income/ideas/1'],
      ['post', '/api/v1/income/ideas/1/develop'],
      ['get', '/api/v1/income/grants'],
      ['post', '/api/v1/income/grants/check'],
      ['patch', '/api/v1/income/grants/1'],
      ['get', '/api/v1/income/market'],
      ['post', '/api/v1/income/market/check'],
    ];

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

  it('starts with the owner’s defaults and an empty dictionary', async () => {
    const res = await as(http().get('/api/v1/income/overview')).expect(200);

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.settings).toMatchObject({
      hoursPerWeek: 10,
      weeklyLlmLimit: 300,
      digestHour: 10,
      digestSize: 5,
      remote: 'preferred',
      minHourlyRate: null,
      models: ['haiku', 'deepseek', 'qwen', 'gpt'],
    });
    expect(res.body.dictionary).toEqual([]);
    expect(res.body.notes).toEqual([]);
    expect(res.body.modelChoices).toContain('gpt');
  });

  it('changes the settings at any time and refuses values out of range', async () => {
    await as(http().patch('/api/v1/income/settings'))
      .send({ hoursPerWeek: 6, minHourlyRate: 2500, weeklyLlmLimit: 150 })
      .expect(200);
    await as(http().patch('/api/v1/income/settings'))
      .send({ minHourlyRate: null })
      .expect(200);
    await as(http().patch('/api/v1/income/settings'))
      .send({ hoursPerWeek: 0 })
      .expect(400);
    await as(http().patch('/api/v1/income/settings'))
      .send({ models: ['nope'] })
      .expect(400);

    const res = await as(http().get('/api/v1/income/overview')).expect(200);

    expect(res.body.settings).toMatchObject({
      hoursPerWeek: 6,
      minHourlyRate: null,
      weeklyLlmLimit: 150,
    });
  });

  it('anonymises with the dictionary and refuses a text where a word survived', async () => {
    const added = await as(http().post('/api/v1/income/dictionary'))
      .send({ term: 'bmazurme' })
      .expect(201);

    expect(added.body).toMatchObject({
      term: 'bmazurme',
      placeholder: 'ANON_1',
    });
    await as(http().post('/api/v1/income/dictionary'))
      .send({ term: 'BMAZURME' })
      .expect(409);

    const ok = await as(http().post('/api/v1/income/check'))
      .send({ text: 'профиль github.com/Bmazurme' })
      .expect(200);

    expect(ok.body).toEqual({
      text: 'профиль github.com/ANON_1',
      replaced: 1,
      leaks: [],
    });

    const leak = await as(http().post('/api/v1/income/check'))
      .send({ text: 'bmazurme_tools' })
      .expect(200);

    expect(leak.body.leaks).toEqual(['b…e (8)']);

    await as(http().patch(`/api/v1/income/dictionary/${added.body.id}`))
      .send({ enabled: false })
      .expect(200);

    const off = await as(http().post('/api/v1/income/check'))
      .send({ text: 'bmazurme' })
      .expect(200);

    expect(off.body).toEqual({ text: 'bmazurme', replaced: 0, leaks: [] });

    await as(
      http().delete(`/api/v1/income/dictionary/${added.body.id}`),
    ).expect(204);
    await as(
      http().delete(`/api/v1/income/dictionary/${added.body.id}`),
    ).expect(404);
  });

  it('keeps the owner’s notes, newest first', async () => {
    await as(http().post('/api/v1/income/notes'))
      .send({ text: 'не предлагать 1С' })
      .expect(201);
    await as(http().post('/api/v1/income/notes'))
      .send({ text: 'интересны embedded и Fusion' })
      .expect(201);
    await as(http().post('/api/v1/income/notes'))
      .send({ text: '' })
      .expect(400);

    const res = await as(http().get('/api/v1/income/overview')).expect(200);

    expect(res.body.notes.map((n: { text: string }) => n.text)).toEqual([
      'интересны embedded и Fusion',
      'не предлагать 1С',
    ]);

    await as(
      http().delete(`/api/v1/income/notes/${res.body.notes[0].id}`),
    ).expect(204);
  });

  it('builds the profile from the sources, the owner’s text and the assets, anonymised — and names every source', async () => {
    await as(http().post('/api/v1/income/dictionary'))
      .send({ term: 'bmazurme', placeholder: 'OWNER' })
      .expect(201);
    await as(http().patch('/api/v1/income/settings'))
      .send({ profileText: 'Инженер, мой GitHub — bmazurme' })
      .expect(200);

    const asset = await as(http().post('/api/v1/income/assets'))
      .send({
        name: 'Proto 450',
        kind: 'product',
        url: 'https://github.com/bmazurme/proto',
      })
      .expect(201);

    await as(http().post('/api/v1/income/assets'))
      .send({ name: 'x', url: 'ftp://nope' })
      .expect(400);

    const res = await as(http().get('/api/v1/income/profile')).expect(200);

    expect(res.headers['cache-control']).toBe('no-store');
    // Vector registers itself; with nothing measured it is «empty», and the profile is the owner's part alone.
    expect(res.body.sources).toEqual([
      {
        name: 'Vector',
        state: res.body.usedSource ? 'ok' : 'empty',
        error: null,
      },
    ]);
    expect(res.body.preview.text).toContain('Инженер, мой GitHub — OWNER');
    expect(res.body.preview.text).toContain('Proto 450 (продукт)');
    expect(res.body.preview.text).toContain('https://github.com/OWNER/proto');
    expect(res.body.preview.text).not.toContain('bmazurme');
    expect(res.body.preview.leaks).toEqual([]);

    await as(http().patch(`/api/v1/income/assets/${asset.body.id}`))
      .send({ status: 'archived' })
      .expect(200);

    const archived = await as(http().get('/api/v1/income/profile')).expect(200);

    expect(archived.body.preview.text).not.toContain('Proto 450');

    const overview = await as(http().get('/api/v1/income/overview')).expect(
      200,
    );

    expect(overview.body.settings.githubLogins).toEqual(['bmazurme']);
    expect(overview.body.assets).toHaveLength(1);

    await as(http().delete(`/api/v1/income/assets/${asset.body.id}`)).expect(
      204,
    );
    await as(http().patch('/api/v1/income/settings'))
      .send({ githubLogins: ['bad login!'] })
      .expect(400);
  });

  it('runs «Придумать сейчас» in the background and reports honestly why no idea came (no model in the pool), spending no budget', async () => {
    await as(http().patch('/api/v1/income/settings'))
      .send({ models: [] })
      .expect(200);
    await as(http().post('/api/v1/income/ideas/generate')).expect(202);

    let state = await as(http().get('/api/v1/income/ideas')).expect(200);

    for (let i = 0; i < 50 && state.body.running; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      state = await as(http().get('/api/v1/income/ideas')).expect(200);
    }

    expect(state.headers['cache-control']).toBe('no-store');
    expect(state.body.running).toBe(false);
    expect(state.body.lastStatus).toBe(
      'по кнопке: в настройках не задано ни одной модели',
    );
    expect(state.body.ideas).toEqual([]);
    expect(state.body.budget).toMatchObject({ used: 0, limit: 150 });
  });

  it('keeps the owner’s mark on an idea and refuses one that does not exist', async () => {
    const [row] = await app
      .get(DataSource)
      .query(
        `INSERT INTO "income_ideas" ("title", "problem", "model") VALUES ('Корпуса', 'нужны корпуса', 'haiku') RETURNING "id"`,
      );

    const marked = await as(http().patch(`/api/v1/income/ideas/${row.id}`))
      .send({ status: 'disliked', note: 'не моё' })
      .expect(200);

    expect(marked.body).toMatchObject({
      status: 'disliked',
      feedbackNote: 'не моё',
      iteration: 1,
    });
    await as(http().patch(`/api/v1/income/ideas/${row.id}`))
      .send({ status: 'maybe' })
      .expect(400);
    await as(http().patch('/api/v1/income/ideas/999999'))
      .send({ status: 'liked' })
      .expect(404);
    await as(http().post('/api/v1/income/ideas/999999/develop'))
      .send({})
      .expect(404);
  });

  it('lists the grant sources before any read, keeps the owner’s mark on a call and refuses a bad one', async () => {
    const empty = await as(http().get('/api/v1/income/grants')).expect(200);

    expect(empty.headers['cache-control']).toBe('no-store');
    expect(empty.body.grants).toEqual([]);
    expect(empty.body.sources.map((s: { key: string }) => s.key)).toEqual([
      'nlnet',
      'ngi',
      'fasie',
    ]);
    expect(empty.body.sources[0]).toMatchObject({
      lastOkAt: null,
      lastError: null,
      items: 0,
    });

    const [row] = await app.get(DataSource).query(
      `INSERT INTO "income_grants" ("source", "externalId", "title", "url", "isOpen", "deadline", "seenAt")
         VALUES ('nlnet', 'call:2027-01-03', 'NLnet: приём заявок', 'https://nlnet.nl/propose/', true, '2027-01-03', now()) RETURNING "id"`,
    );

    const marked = await as(http().patch(`/api/v1/income/grants/${row.id}`))
      .send({ mark: 'interesting' })
      .expect(200);

    expect(marked.body).toMatchObject({
      mark: 'interesting',
      isOpen: true,
      deadline: '2027-01-03',
    });
    await as(http().patch(`/api/v1/income/grants/${row.id}`))
      .send({ mark: 'maybe' })
      .expect(400);
    await as(http().patch('/api/v1/income/grants/999999'))
      .send({ mark: 'hidden' })
      .expect(404);
  });

  it('shows the market from what was stored — shares, the trend between two 4-week windows, the boards — without a read', async () => {
    const db = app.get(DataSource);
    const values = (daysAgo: number, n: number, withTs: number) =>
      Array.from(
        { length: n },
        (_, i) =>
          `('remotive', 'e2e-${daysAgo}-${i}', now() - interval '${daysAgo} days', '${JSON.stringify(i < withTs ? ['typescript'] : [])}', ${i < 4})`,
      ).join(', ');

    await db.query(
      `INSERT INTO "income_market_jobs" ("source", "jobId", "firstSeenAt", "terms", "worldwide") VALUES ${values(40, 20, 5)}, ${values(3, 20, 10)}`,
    );

    const res = await as(http().get('/api/v1/income/market')).expect(200);
    const ts = res.body.terms.find(
      (t: { key: string }) => t.key === 'typescript',
    );

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      jobsNow: 20,
      jobsBefore: 20,
      hasTrend: true,
      worldwideShare: 0.2,
    });
    expect(ts).toMatchObject({
      countNow: 10,
      shareNow: 0.5,
      shareBefore: 0.25,
    });
    expect(ts.change).toBeCloseTo(0.25);
    expect(res.body.sources.map((s: { key: string }) => s.key)).toEqual([
      'remotive',
      'remoteok',
      'himalayas',
    ]);
  });

  it('shows the owner Income’s items in the Inbox, and nothing of them to anyone else', async () => {
    await app
      .get(DataSource)
      .query(
        `INSERT INTO "income_ideas" ("title", "problem", "model", "status") VALUES ('Идея для Inbox', 'p', 'haiku', 'new')`,
      );

    const mine = await as(http().get('/api/v1/inbox')).expect(200);
    const item = mine.body.find((i: { id: string }) => i.id === 'income:ideas');

    expect(item).toMatchObject({ kind: 'module', link: '/income?tab=ideas' });
    expect(item.title).toMatch(/^Доход: \d+ нов/);

    const theirs = await as(http().get('/api/v1/inbox'), stranger).expect(200);

    expect(theirs.body.some((i: { kind: string }) => i.kind === 'module')).toBe(
      false,
    );
  });
});
