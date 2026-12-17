import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SettingsType } from '@reports/shared';

// settings/props.ts reads the real settings.json on disk: mocked, as in subscription/gitlab-client.test.ts.
const getSettingsMock = vi.fn<() => SettingsType>();
vi.mock('../settings/props', () => ({ getSettings: () => getSettingsMock() }));

const { addYearMilestones, createMilestone, listGroups, listMilestones, parseGroupId, updateMilestone } = await import('./gitlab-milestones');

const API = 'https://gitlab.example.com/api/v4';

function stubSettings(overrides: Partial<SettingsType> = {}) {
  getSettingsMock.mockReturnValue({
    gitlabUrl: `${API}/`,
    privateToken: 'token-123',
    userId: '',
    employee: '',
    company: '',
    bridgeApiUrl: '',
    bridgeApiKey: '',
    ...overrides,
  });
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

const raw = (title: string, extra: object = {}) => ({
  id: title.length * 1000 + Number(title.replace(/\D/g, '')),
  title,
  description: null,
  start_date: null,
  due_date: null,
  state: 'active',
  web_url: `https://gitlab.example.com/groups/g/-/milestones/1`,
  ...extra,
});

beforeEach(() => stubSettings());
afterEach(() => vi.unstubAllGlobals());

describe('without GitLab settings', () => {
  it('says what to fill in, and does not call the network', async () => {
    stubSettings({ gitlabUrl: '', privateToken: '' });
    const fetchMock = vi.fn();

    vi.stubGlobal('fetch', fetchMock);

    await expect(listGroups()).rejects.toThrow('не настроена');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('listGroups', () => {
  it('lists the groups the user is a member of, with the token and without a double slash in the URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json([{ id: 7, name: 'Core', full_path: 'acme/core' }]));

    vi.stubGlobal('fetch', fetchMock);

    expect(await listGroups()).toEqual([{ id: 7, name: 'Core', fullPath: 'acme/core' }]);

    const [url, init] = fetchMock.mock.calls[0];

    expect(url).toBe(`${API}/groups?min_access_level=10&order_by=path&sort=asc&per_page=100&page=1`);
    expect(init.headers).toMatchObject({ 'Private-Token': 'token-123' });
  });

  it('asks GitLab for an order it accepts (name | path | id | similarity), and puts the list in full-path order itself', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      json([
        { id: 2, name: 'Web', full_path: 'acme/web' },
        { id: 1, name: 'Acme', full_path: 'acme' },
        { id: 3, name: 'Core', full_path: 'acme/core' },
      ]),
    );

    vi.stubGlobal('fetch', fetchMock);

    const groups = await listGroups();
    const asked = new URL(fetchMock.mock.calls[0][0] as string).searchParams.get('order_by');

    expect(['name', 'path', 'id', 'similarity']).toContain(asked);
    expect(groups.map((group) => group.fullPath)).toEqual(['acme', 'acme/core', 'acme/web']);
  });

  it('reads every page', async () => {
    const page = (from: number, count: number) => json(Array.from({ length: count }, (_, i) => ({ id: from + i, name: `g${from + i}`, full_path: `g${from + i}` })));
    const fetchMock = vi.fn().mockResolvedValueOnce(page(1, 100)).mockResolvedValueOnce(page(101, 5));

    vi.stubGlobal('fetch', fetchMock);

    expect(await listGroups()).toHaveLength(105);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('listMilestones', () => {
  it('maps GitLab\'s fields and puts the latest due date first', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        json([
          raw('2027-01', { start_date: '2027-01-01', due_date: '2027-01-31' }),
          raw('2027', { start_date: '2027-01-01', due_date: '2027-12-31', description: 'год', state: 'closed' }),
        ]),
      ),
    );

    const milestones = await listMilestones('7');

    expect(milestones.map((milestone) => milestone.title)).toEqual(['2027', '2027-01']);
    expect(milestones[0]).toMatchObject({ description: 'год', startDate: '2027-01-01', dueDate: '2027-12-31', state: 'closed' });
    expect(milestones[1].description).toBe('');
  });
});

describe('createMilestone / updateMilestone', () => {
  it('sends snake_case fields', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(raw('2027-03')));

    vi.stubGlobal('fetch', fetchMock);

    await createMilestone('7', { title: ' 2027-03 ', description: 'март', startDate: '2027-03-01', dueDate: '2027-03-31' });

    const [url, init] = fetchMock.mock.calls[0];

    expect(url).toBe(`${API}/groups/7/milestones`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ title: '2027-03', description: 'март', start_date: '2027-03-01', due_date: '2027-03-31' });
  });

  it('updates with PUT, closes through state_event and clears a date with an empty string', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(raw('x')));

    vi.stubGlobal('fetch', fetchMock);

    await updateMilestone('7', '55', { state: 'closed', dueDate: null });

    const [url, init] = fetchMock.mock.calls[0];

    expect(url).toBe(`${API}/groups/7/milestones/55`);
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ state_event: 'close', due_date: '' });
  });

  it('refuses an empty title and impossible dates before calling GitLab', async () => {
    const fetchMock = vi.fn();

    vi.stubGlobal('fetch', fetchMock);

    await expect(createMilestone('7', { title: '  ' })).rejects.toThrow('название');
    await expect(createMilestone('7', { title: 'a', startDate: '2027-02-10', dueDate: '2027-02-01' })).rejects.toThrow('позже');
    await expect(createMilestone('7', { title: 'a', startDate: '10.02.2027' })).rejects.toThrow('ГГГГ-ММ-ДД');
    await expect(updateMilestone('7', '1', { title: '' })).rejects.toThrow('название');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('turns a GitLab refusal into words, with a hint for the usual causes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ message: { title: ['already exists'] } }, 403)));

    await expect(createMilestone('7', { title: 'a' })).rejects.toThrow(/403.*нет прав.*already exists/);
  });
});

describe('addYearMilestones', () => {
  // GET list → what the group has; POST → echoes a milestone (or fails for the titles in `refuse`).
  function groupWith(existing: string[], refuse: string[] = []) {
    const posted: Record<string, string>[] = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (init.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, string>;

        if (refuse.includes(body.title)) return json({ message: 'nope' }, 400);

        posted.push(body);

        return json(raw(body.title));
      }

      void url;

      return json(existing.map((title) => raw(title)));
    });

    vi.stubGlobal('fetch', fetchMock);

    return posted;
  }

  it('creates the 13 milestones of 2027 with dates that match their names', async () => {
    const posted = groupWith([]);
    const result = await addYearMilestones('7', 2027);

    expect(result.created).toHaveLength(13);
    expect(result.skipped).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(posted[0]).toEqual({ title: '2027', start_date: '2027-01-01', due_date: '2027-12-31' });
    expect(posted[2]).toEqual({ title: '2027-02', start_date: '2027-02-01', due_date: '2027-02-28' });
    expect(posted[12]).toEqual({ title: '2027-12', start_date: '2027-12-01', due_date: '2027-12-31' });
  });

  it('leaves the ones the group already has, so a second press changes nothing', async () => {
    const posted = groupWith(['2027', '2027-01']);
    const result = await addYearMilestones('7', 2027);

    expect(result.skipped).toEqual(['2027', '2027-01']);
    expect(result.created).toHaveLength(11);
    expect(posted.map((body) => body.title)).not.toContain('2027-01');
  });

  it('goes on after one refusal and reports it', async () => {
    groupWith([], ['2027-05']);

    const result = await addYearMilestones('7', 2027);

    expect(result.created).toHaveLength(12);
    expect(result.failed).toEqual([{ title: '2027-05', reason: expect.stringContaining('nope') }]);
  });
});

describe('parseGroupId', () => {
  it('takes a numeric id only', () => {
    expect(parseGroupId('42')).toBe('42');
    expect(() => parseGroupId('acme/core')).toThrow('Некорректный');
    expect(() => parseGroupId('../x')).toThrow('Некорректный');
    expect(() => parseGroupId(undefined)).toThrow('Некорректный');
  });
});
