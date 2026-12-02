import { LeaderOnly } from './leader-only.decorator';
import { leaderGate, mustStep, parseLeaderTxt } from './leader-state';
import { LeaderMiddleware } from './leader.middleware';
import { LeaderService } from './leader.service';

afterEach(() => leaderGate.setFenced(false));

describe('parseLeaderTxt', () => {
  it('reads the record promote writes, ignoring the timestamp and spaces', () => {
    expect(parseLeaderTxt('epoch=7;site=pi;ts=2026-12-02T10:00:00Z')).toEqual({
      epoch: 7,
      site: 'pi',
    });
    expect(parseLeaderTxt(' epoch = 3 ; site = vm ')).toEqual({
      epoch: 3,
      site: 'vm',
    });
  });

  it.each([
    '',
    'hello',
    'epoch=x;site=pi',
    'epoch=-1;site=pi',
    'epoch=2',
    'site=pi',
    'epoch=1.5;site=pi',
    'epoch=2;site=a b',
    'v=spf1 include:x -all',
  ])('is no verdict for «%s» (never a reason to stop)', (text) => {
    expect(parseLeaderTxt(text)).toBeNull();
  });
});

describe('mustStep', () => {
  const own = { epoch: 5, site: 'vm' };

  it('only a HIGHER epoch of ANOTHER site replaces us', () => {
    expect(mustStep(own, { epoch: 6, site: 'pi' })).toBe(true);
    expect(mustStep(own, { epoch: 5, site: 'pi' })).toBe(false);
    expect(mustStep(own, { epoch: 4, site: 'pi' })).toBe(false);
    expect(mustStep(own, { epoch: 9, site: 'vm' })).toBe(false);
    expect(mustStep(own, null)).toBe(false);
  });
});

describe('LeaderOnly', () => {
  class Job {
    runs = 0;
    @LeaderOnly()
    tick(by: number) {
      this.runs += by;

      return this.runs;
    }
  }

  it('runs the tick while allowed, skips it while fenced, and keeps the name and `this`', () => {
    const job = new Job();

    expect(job.tick(2)).toBe(2);
    leaderGate.setFenced(true);
    expect(job.tick(5)).toBeUndefined();
    expect(job.runs).toBe(2);
    leaderGate.setFenced(false);
    expect(job.tick(1)).toBe(3);
    expect(Job.prototype.tick.name).toBe('tick');
  });
});

describe('LeaderService', () => {
  function build(
    env: Record<string, string>,
    row: { epoch: number; site: string } | null = { epoch: 2, site: 'vm' },
  ) {
    const store = { row };
    const repo = {
      findOneBy: jest.fn(async () => store.row),
      save: jest.fn(async (value: { epoch: number; site: string }) => {
        store.row = value;

        return value;
      }),
    };
    const service = new LeaderService(
      { get: (key: string) => env[key] } as never,
      repo as never,
    );
    const txt = jest.fn<Promise<string[] | null>, [string, string[]]>();

    service.readTxt = txt;

    return { service, repo, txt };
  }

  const ON = { SITE_ID: 'vm', LEADER_ENFORCE: 'on' };

  it('stops acting when the record names another site with a higher epoch, and acts again when it no longer does', async () => {
    const { service, txt } = build(ON);

    txt.mockResolvedValueOnce(['epoch=3;site=pi;ts=x']);
    await service.check();
    expect(leaderGate.allowed()).toBe(false);
    expect(service.status()).toMatchObject({
      leader: false,
      superseded: true,
      record: { epoch: 3, site: 'pi' },
    });

    txt.mockResolvedValueOnce(['epoch=2;site=vm']);
    await service.check();
    expect(leaderGate.allowed()).toBe(true);
    expect(service.status().superseded).toBe(false);
  });

  it('asks the zone’s own name servers for the configured name', async () => {
    const { service, txt } = build({
      ...ON,
      LEADER_TXT_NAME: '_l.example.org',
      LEADER_DNS_SERVERS: 'a.ns, b.ns',
    });

    txt.mockResolvedValueOnce([]);
    await service.check();

    expect(txt).toHaveBeenCalledWith('_l.example.org', ['a.ns', 'b.ns']);
  });

  it('a DNS outage changes nothing: a working site keeps working, a fenced one stays fenced', async () => {
    const { service, txt } = build(ON);

    txt.mockResolvedValueOnce(null);
    await service.check();
    expect(leaderGate.allowed()).toBe(true);
    expect(service.status().unreadable).toBe(true);

    txt.mockResolvedValueOnce(['epoch=3;site=pi']);
    await service.check();
    txt.mockResolvedValueOnce(null);
    await service.check();
    expect(leaderGate.allowed()).toBe(false);

    txt.mockRejectedValueOnce(new Error('boom'));
    await service.check();
    expect(leaderGate.allowed()).toBe(false);
  });

  it('no record, or one it cannot read, is not a reason to stop; the highest epoch of several wins', async () => {
    const { service, txt } = build(ON);

    txt.mockResolvedValueOnce([]);
    await service.check();
    expect(leaderGate.allowed()).toBe(true);

    txt.mockResolvedValueOnce(['v=spf1 -all', 'epoch=oops;site=pi']);
    await service.check();
    expect(leaderGate.allowed()).toBe(true);

    txt.mockResolvedValueOnce([
      'epoch=3;site=pi',
      'epoch=4;site=vm',
      'epoch=9;site=pi',
    ]);
    await service.check();
    expect(service.status().record).toEqual({ epoch: 9, site: 'pi' });
    expect(leaderGate.allowed()).toBe(false);
  });

  it('with enforcement off (the default) it only reports that it WOULD have stopped', async () => {
    const { service, txt } = build({ SITE_ID: 'vm' });

    txt.mockResolvedValueOnce(['epoch=3;site=pi']);
    await service.check();

    expect(leaderGate.allowed()).toBe(true);
    expect(service.status()).toMatchObject({
      enforce: false,
      leader: true,
      superseded: true,
    });
  });

  it('creates its own row on the first start (epoch 1, its site) and does not rewrite a row of an existing term', async () => {
    const fresh = build(ON, null);

    await fresh.service.loadOwnTerm();
    expect(fresh.repo.save).toHaveBeenCalledWith({
      id: 1,
      epoch: 1,
      site: 'vm',
    });
    expect(fresh.service.status()).toMatchObject({ epoch: 1, site: 'vm' });

    const existing = build({ LEADER_ENFORCE: 'on' }, { epoch: 7, site: 'pi' });

    await existing.service.loadOwnTerm();
    expect(existing.repo.save).not.toHaveBeenCalled();
    expect(existing.service.status()).toMatchObject({ epoch: 7, site: 'pi' });
  });

  it('SITE_ID names the site, the row only gives the epoch (a row made before SITE_ID was set must not rename it)', async () => {
    const { service } = build(ON, { epoch: 4, site: 'single' });

    await service.loadOwnTerm();
    expect(service.status()).toMatchObject({ epoch: 4, site: 'vm' });

    const other = build(ON, { epoch: 4, site: 'pi' });

    await other.service.loadOwnTerm();
    expect(other.service.status()).toMatchObject({ epoch: 4, site: 'vm' });
  });

  it('without SITE_ID it is the only site there is: «single»', async () => {
    const { service, txt } = build({}, { epoch: 1, site: 'single' });

    txt.mockResolvedValueOnce([]);
    await service.check();
    expect(service.status()).toMatchObject({ site: 'single', leader: true });
  });
});

describe('LeaderMiddleware', () => {
  const run = (method: string) => {
    const response = {
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    new LeaderMiddleware({ site: () => 'vm' } as never).use(
      { method } as never,
      response as never,
      next,
    );

    return { response, next };
  };

  it('names the site on every answer and lets everything through while leading', () => {
    const { response, next } = run('POST');

    expect(response.setHeader).toHaveBeenCalledWith('X-Pipe-Site', 'vm');
    expect(next).toHaveBeenCalled();
  });

  it('a replaced site refuses what changes state with 503, but still reads and answers', () => {
    leaderGate.setFenced(true);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const { response, next } = run(method);

      expect(response.status).toHaveBeenCalledWith(503);
      expect(next).not.toHaveBeenCalled();
    }

    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const { response, next } = run(method);

      expect(response.setHeader).toHaveBeenCalledWith('X-Pipe-Site', 'vm');
      expect(next).toHaveBeenCalled();
    }
  });
});
