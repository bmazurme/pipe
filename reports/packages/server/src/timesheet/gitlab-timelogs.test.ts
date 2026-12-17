import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsType } from '@reports/shared';

const getSettingsMock = vi.fn<() => SettingsType>();
vi.mock('../settings/props', () => ({ getSettings: () => getSettingsMock() }));

const { fetchSpentByDay, graphqlUrl, realGraphql } = await import('./gitlab-timelogs');
const { computeUndertime, parsePeriod, localToday } = await import('./handler');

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
