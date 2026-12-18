import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsType } from '@reports/shared';

const getSettingsMock = vi.fn<() => SettingsType>();
vi.mock('../settings/props', () => ({ getSettings: () => getSettingsMock() }));

const { fetchMonthEntries, fetchSpentByDay, graphqlUrl, realGraphql } = await import('./gitlab-timelogs');
const { computeMonthLog, computeUndertime, parsePeriod, localToday } = await import('./handler');

const settings = (over: Partial<SettingsType> = {}): SettingsType => ({ gitlabUrl: 'https://gitlab.example.com/api/v4/', privateToken: 'tok', userId: '', employee: '', company: '', bridgeApiUrl: '', bridgeApiKey: '', ...over });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => getSettingsMock.mockReturnValue(settings()));
afterEach(() => vi.unstubAllGlobals());

describe('graphqlUrl', () => {
  it('replaces /api/v4 with /api/graphql, whatever the trailing slash', () => {
    expect(graphqlUrl('https://gitlab.example.com/api/v4/')).toBe('https://gitlab.example.com/api/graphql');
    expect(graphqlUrl('https://host/gitlab/api/v4')).toBe('https://host/gitlab/api/graphql');
  });
});

describe('fetchSpentByDay', () => {
  const page = (nodes: object[], next: string | null = null) => ({ timelogs: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes } });

  it('sums seconds per UTC day of the month over every page, for the token’s owner', async () => {
    const calls: { query: string; variables?: Record<string, unknown> }[] = [];
    const pages = [
      page([{ spentAt: '2026-12-01T00:00:00Z', timeSpent: 3600 }, { spentAt: '2026-12-01T10:00:00Z', timeSpent: 1800 }], 'c1'),
      page([{ spentAt: '2026-12-02T09:00:00Z', timeSpent: 7200 }, { spentAt: '2026-11-30T23:00:00Z', timeSpent: 999 }, { spentAt: '2026-12-02T12:00:00Z', timeSpent: -600 }, { spentAt: null, timeSpent: 5 }]),
    ];
    const call = vi.fn(async (query: string, variables?: Record<string, unknown>) => {
      calls.push({ query, variables });

      return query.includes('currentUser') ? { currentUser: { username: 'anna' } } : pages.shift();
    });

    const seconds = await fetchSpentByDay(2026, 12, call);

    expect([...seconds]).toEqual([['2026-12-01', 5400], ['2026-12-02', 6600]]);
    expect(calls[1].variables).toMatchObject({ username: 'anna', start: '2026-12-01T00:00:00Z', end: '2026-12-31T23:59:59Z', after: null });
    expect(calls[2].variables).toMatchObject({ after: 'c1' });
  });

  it('says so when GitLab does not name the token’s owner', async () => {
    await expect(fetchSpentByDay(2026, 12, async () => ({ currentUser: null }))).rejects.toThrow('владельца токена');
  });
});

describe('realGraphql', () => {
  it('posts the query with the token to /api/graphql and returns data', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json({ data: { currentUser: { username: 'anna' } } }));

    vi.stubGlobal('fetch', fetchMock);

    await expect(realGraphql('query { currentUser { username } }')).resolves.toEqual({ currentUser: { username: 'anna' } });

    const [url, init] = fetchMock.mock.calls[0];

    expect(String(url)).toBe('https://gitlab.example.com/api/graphql');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Private-Token']).toBe('tok');
  });

  it('does not call the network without settings', async () => {
    getSettingsMock.mockReturnValue(settings({ gitlabUrl: '', privateToken: '' }));
    const fetchMock = vi.fn();

    vi.stubGlobal('fetch', fetchMock);

    await expect(realGraphql('query { x }')).rejects.toThrow('не настроена');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('explains a GitLab that has no timelogs, and a bad token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ errors: [{ message: "Field 'timelogs' doesn't exist on type 'Query'" }] })));
    await expect(realGraphql('q')).rejects.toThrow('15.3');

    vi.stubGlobal('fetch', vi.fn(async () => json({ message: '401 Unauthorized' }, 401)));
    await expect(realGraphql('q')).rejects.toThrow(/401.*read_api/);
  });
});

describe('computeUndertime', () => {
  it('reads the period from the query, defaulting to the current month, and refuses nonsense', () => {
    const now = new Date(2026, 11, 17);

    expect(parsePeriod({}, now)).toEqual({ year: 2026, month: 12 });
    expect(parsePeriod({ year: '2027', month: '2' }, now)).toEqual({ year: 2027, month: 2 });
    expect(() => parsePeriod({ month: '13' }, now)).toThrow('Месяц');
    expect(() => parsePeriod({ year: 'abc' }, now)).toThrow('Год');
    expect(localToday(now)).toBe('2026-12-17');
  });

  it('puts what GitLab logged against the calendar of that year', async () => {
    const call = async (query: string) =>
      query.includes('currentUser')
        ? { currentUser: { username: 'anna' } }
        : { timelogs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ spentAt: '2026-12-01T09:00:00Z', timeSpent: 8 * 3600 }] } };

    const view = await computeUndertime({ year: '2026', month: '12' }, new Date(2026, 11, 3), call);

    expect(view).toMatchObject({ year: 2026, month: 12, logged: 8 });
    expect(view.missedDays).toEqual(['2026-12-02']);
  });
});

describe('fetchMonthEntries', () => {
  const issue = (iid: number, title: string, reference: string) => ({ iid, title, webUrl: `https://gitlab.example.com/${reference}`, reference });
  const entry = (spentAt: string, timeSpent: number, target: object, summary: string | null = null) => ({ spentAt, timeSpent, summary, ...target });
  const asks = (pages: object[]) => {
    const calls: { query: string; variables?: Record<string, unknown> }[] = [];
    const call = vi.fn(async (query: string, variables?: Record<string, unknown>) => {
      calls.push({ query, variables });

      return query.includes('currentUser') ? { currentUser: { username: 'anna' } } : pages.shift();
    });

    return { call, calls };
  };

  it('adds up the entries of one task and day, keeps each comment once, and orders by day then task', async () => {
    const { call, calls } = asks([
      {
        timelogs: {
          pageInfo: { hasNextPage: true, endCursor: 'c1' },
          nodes: [
            entry('2026-12-02T09:00:00Z', 3600, { issue: issue(15, 'Вход', 'g/p#15') }, 'починил вход'),
            entry('2026-12-01T09:00:00Z', 1800, { mergeRequest: issue(7, 'MR семь', 'g/p!7') }),
            entry('2026-12-02T14:00:00Z', 1800, { issue: issue(15, 'Вход', 'g/p#15') }, 'починил вход'),
          ],
        },
      },
      { timelogs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [entry('2026-12-02T15:00:00Z', 900, { issue: issue(15, 'Вход', 'g/p#15') }, 'тесты')] } },
    ]);

    const entries = await fetchMonthEntries(2026, 12, call);

    expect(entries).toEqual([
      { date: '2026-12-01', kind: 'MergeRequest', reference: 'g/p!7', title: 'MR семь', url: 'https://gitlab.example.com/g/p!7', hours: 0.5, summaries: [] },
      { date: '2026-12-02', kind: 'Issue', reference: 'g/p#15', title: 'Вход', url: 'https://gitlab.example.com/g/p#15', hours: 1.75, summaries: ['починил вход', 'тесты'] },
    ]);
    expect(calls[1].variables).toMatchObject({ username: 'anna', start: '2026-12-01T00:00:00Z', end: '2026-12-31T23:59:59Z', after: null });
    expect(calls[2].variables).toMatchObject({ after: 'c1' });
    expect(calls[1].query).toContain('reference(full: true)');
  });

  it('counts time taken back, and leaves out entries outside the month, without a date, or on neither an issue nor a merge request', async () => {
    const { call } = asks([
      {
        timelogs: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            entry('2026-12-03T09:00:00Z', 7200, { issue: issue(1, 'A', 'g/p#1') }),
            entry('2026-12-03T10:00:00Z', -1800, { issue: issue(1, 'A', 'g/p#1') }),
            entry('2026-11-30T23:00:00Z', 3600, { issue: issue(1, 'A', 'g/p#1') }),
            entry(null as never, 3600, { issue: issue(1, 'A', 'g/p#1') }),
            entry('2026-12-04T09:00:00Z', 3600, {}),
            entry('2026-12-04T09:00:00Z', Number.NaN, { issue: issue(2, 'B', 'g/p#2') }),
          ],
        },
      },
    ]);

    const entries = await fetchMonthEntries(2026, 12, call);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ reference: 'g/p#1', hours: 1.5 });
  });

  it('falls back to #iid / !iid when GitLab gives no reference, and says so when the token has no owner', async () => {
    const { call } = asks([{ timelogs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [entry('2026-12-01T09:00:00Z', 3600, { issue: { iid: 4, title: 'T', webUrl: 'u' } }), entry('2026-12-01T09:00:00Z', 3600, { mergeRequest: { iid: 5, title: 'M', webUrl: 'v' } })] } }]);

    expect((await fetchMonthEntries(2026, 12, call)).map((e) => e.reference)).toEqual(['!5', '#4']);
    await expect(fetchMonthEntries(2026, 12, async () => ({ currentUser: null }))).rejects.toThrow('владельца токена');
  });
});

describe('computeMonthLog', () => {
  it('returns the entries of the asked month with their total, and refuses a bad month', async () => {
    const call = async (query: string) =>
      query.includes('currentUser')
        ? { currentUser: { username: 'anna' } }
        : { timelogs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ spentAt: '2026-12-01T09:00:00Z', timeSpent: 5400, issue: { iid: 1, title: 'A', webUrl: 'u', reference: 'g/p#1' } }, { spentAt: '2026-12-02T09:00:00Z', timeSpent: 1800, issue: { iid: 2, title: 'B', webUrl: 'u', reference: 'g/p#2' } }] } };

    const log = await computeMonthLog({ year: '2026', month: '12' }, new Date('2026-12-18T12:00:00Z'), call);

    expect(log).toMatchObject({ year: 2026, month: 12, totalHours: 2 });
    expect(log.entries).toHaveLength(2);
    await expect(computeMonthLog({ year: '2026', month: '13' }, new Date(), call)).rejects.toThrow('Месяц');
  });
});
