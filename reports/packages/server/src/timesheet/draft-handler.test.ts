import { describe, expect, it, vi } from 'vitest';

vi.mock('../settings/props', () => ({ getSettings: () => ({ gitlabUrl: 'https://git.example/api/v4', privateToken: 't', userId: '42' }) }));
vi.mock('../counts/props', () => ({ getProps: () => ({ holidays: [], shortDays: [], badDays: [], offDays: [] }) }));

const { computeMonthDrafts, computeTimesheetDraft, confirmMonthApply, confirmTimesheetDraft, confirmTimesheetUndo, handleApplyMonthDrafts, handleApplyTimesheetDraft, handleUndoTimesheetDraft, MAX_MONTH_DAYS, MAX_MONTH_ENTRIES, parseMonthApply } = await import('./draft-handler');

const NOW = new Date(2026, 11, 17, 19, 0, 0);

// GitLab as the undertime view sees it: the owner of the token and what that person logged in December (by day, in seconds).
const graphql = (logged: Record<string, number>) => async (query: string) =>
  query.includes('currentUser')
    ? { currentUser: { username: 'anna' } }
    : { timelogs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: Object.entries(logged).map(([date, seconds]) => ({ spentAt: `${date}T12:00:00Z`, timeSpent: seconds })) } };

const rest = (events: object[]) => async (path: string) => (path.includes('/events') ? events : { title: 'Заголовок' });

describe('computeTimesheetDraft', () => {
  it('splits what the day is short by over what GitLab says was done, and names the items', async () => {
    const draft = await computeTimesheetDraft('2026-12-10', {
      now: NOW,
      call: graphql({ '2026-12-10': 2 * 3600 }),
      get: rest([{ created_at: '2026-12-10T09:00:00Z', project_id: 1, action_name: 'pushed to', push_data: { commit_count: 2, ref: '15-fix', ref_type: 'branch' } }]),
    });

    expect(draft).toMatchObject({ date: '2026-12-10', expected: 8, logged: 2, missing: 6 });
    expect(draft.items).toEqual([expect.objectContaining({ projectId: 1, iid: 15, hours: 6, title: 'Заголовок' })]);
  });

  it('offers nothing for a day that is already complete', async () => {
    const draft = await computeTimesheetDraft('2026-12-10', {
      now: NOW,
      call: graphql({ '2026-12-10': 8 * 3600 }),
      get: rest([{ created_at: '2026-12-10T09:00:00Z', project_id: 1, action_name: 'closed', target_type: 'Issue', target_iid: 3 }]),
    });

    expect(draft.missing).toBe(0);
    expect(draft.items).toEqual([]);
  });

  it('refuses a day in the future', async () => {
    await expect(computeTimesheetDraft('2026-12-18', { now: NOW, call: graphql({}), get: rest([]) })).rejects.toThrow('будущий');
  });
});

describe('confirmTimesheetDraft', () => {
  it('logs the confirmed entries, and nothing that fails validation', async () => {
    const created: unknown[] = [];
    const deps = {
      now: NOW,
      get: async () => ({ id: 700 }),
      call: async (_query: string, variables?: Record<string, unknown>) => {
        created.push(variables);

        return { timelogCreate: { errors: [] } };
      },
    };

    const result = await confirmTimesheetDraft({ date: '2026-12-10', entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 6 }] }, deps);

    expect(result.results).toEqual([expect.objectContaining({ ok: true, hours: 6 })]);
    expect(created).toHaveLength(1);

    await expect(confirmTimesheetDraft({ date: '2026-12-10', entries: [] }, deps)).rejects.toThrow();
    await expect(confirmTimesheetDraft({ date: '2027-01-01', entries: [{ projectId: 1, kind: 'Issue', iid: 1, hours: 1 }] }, deps)).rejects.toThrow('будущий');
    await expect(confirmTimesheetDraft(undefined, deps)).rejects.toThrow();
    expect(created).toHaveLength(1);
  });
});

describe('handleApplyTimesheetDraft', () => {
  it('turns away a request that is not JSON, before anything reaches GitLab', async () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };

    await handleApplyTimesheetDraft({ is: () => false } as never, res as never);

    expect(res.status).toHaveBeenCalledWith(415);
  });
});

describe('confirmTimesheetUndo', () => {
  it('takes back what the confirmation just logged, and refuses an id that is not a timelog', async () => {
    const logged = await confirmTimesheetDraft(
      { date: '2026-12-10', entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 1 }] },
      { now: NOW, get: async () => ({ id: 700 }), call: async () => ({ timelogCreate: { errors: [], timelog: { id: 'gid://gitlab/Timelog/321' } } }) },
    );
    const id = logged.results[0].timelogId as string;

    expect(id).toBe('gid://gitlab/Timelog/321');
    await expect(confirmTimesheetUndo({ ids: ['gid://gitlab/Issue/1'] })).rejects.toThrow('Неверный');
    await expect(confirmTimesheetUndo(undefined)).rejects.toThrow('пуст');

    const undone = await confirmTimesheetUndo({ ids: [id] }, { call: async () => ({ timelogDelete: { errors: [] } }) });

    expect(undone.results).toEqual([{ id, ok: true }]);
  });
});

describe('handleUndoTimesheetDraft', () => {
  it('turns away a request that is not JSON', async () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };

    await handleUndoTimesheetDraft({ is: () => false } as never, res as never);

    expect(res.status).toHaveBeenCalledWith(415);
  });
});

describe('computeMonthDrafts', () => {
  const push = (day: string) => ({ created_at: `${day}T09:00:00Z`, project_id: 1, action_name: 'pushed to', push_data: { commit_count: 2, ref: '15-fix', ref_type: 'branch' } });

  it('drafts every past day that is short of its norm, oldest first, and skips the complete ones and the days to come', async () => {
    const asked: string[] = [];
    const get = async (path: string) => {
      asked.push(path);

      return path.includes('/events') ? [push('2026-12-03'), push('2026-12-04')] : { title: 'Заголовок' };
    };
    const month = await computeMonthDrafts({ year: '2026', month: '12' }, { now: NOW, call: graphql({ '2026-12-01': 8 * 3600, '2026-12-02': 6 * 3600 }), get });

    expect(month).toMatchObject({ year: 2026, month: 12, skippedOld: 0 });
    // Weekdays of 1–16 December that are short: the 1st is complete, the 2nd is short by 2 h.
    expect(month.days.map((day) => day.date)).toEqual(['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16']);
    expect(month.days[0]).toMatchObject({ missing: 2, items: [] });
    expect(month.days[1]).toMatchObject({ missing: 8 });
    expect(month.days[1].items).toEqual([expect.objectContaining({ iid: 15, hours: 8, title: 'Заголовок' })]);
    // The one issue is looked up once, however many days point at it.
    expect(asked.filter((path) => path === '/projects/1/issues/15')).toHaveLength(1);
  });

  it('counts, and does not offer, short days older than a draft goes back', async () => {
    const month = await computeMonthDrafts({ year: '2026', month: '9' }, { now: NOW, call: graphql({}), get: rest([]) });

    expect(month.days).toEqual([]);
    expect(month.skippedOld).toBeGreaterThan(0);
  });
});

describe('parseMonthApply', () => {
  const day = (date: string, hours = 2) => ({ date, entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours }] });

  it('accepts a sound month and refuses what must never reach GitLab, all before any write', () => {
    expect(parseMonthApply({ days: [day('2026-12-02'), day('2026-12-03')] }, NOW.getTime()).map((item) => item.date)).toEqual(['2026-12-02', '2026-12-03']);
    expect(() => parseMonthApply({ days: [] }, NOW.getTime())).toThrow('пуст');
    expect(() => parseMonthApply(undefined, NOW.getTime())).toThrow('пуст');
    expect(() => parseMonthApply({ days: [day('2026-12-02'), day('2026-12-02')] }, NOW.getTime())).toThrow('дважды');
    expect(() => parseMonthApply({ days: [day('2026-12-30')] }, NOW.getTime())).toThrow('будущий');
    expect(() => parseMonthApply({ days: [day('2026-12-02', 13)] }, NOW.getTime())).toThrow('Часы');
    expect(() => parseMonthApply({ days: [{ date: '2026-12-02', entries: [] }] }, NOW.getTime())).toThrow('пуст');
    expect(() => parseMonthApply({ days: Array.from({ length: MAX_MONTH_DAYS + 1 }, (_, n) => day(`2026-11-${String(n + 1).padStart(2, '0')}`)) }, NOW.getTime())).toThrow('не больше');
  });

  it('caps the entries of a whole month', () => {
    const entries = Array.from({ length: 20 }, (_, n) => ({ projectId: 1, kind: 'Issue', iid: n + 1, hours: 0.25 }));
    const days = Array.from({ length: 11 }, (_, n) => ({ date: `2026-12-${String(n + 1).padStart(2, '0')}`, entries }));

    expect(days.length * entries.length).toBeGreaterThan(MAX_MONTH_ENTRIES);
    expect(() => parseMonthApply({ days }, NOW.getTime())).toThrow('записей');
  });
});

describe('confirmMonthApply', () => {
  it('logs the days one after another and answers per day; a bad request logs nothing', async () => {
    const created: { issuableId: string; spentAt: string }[] = [];
    const deps = {
      now: NOW,
      get: async () => ({ id: 700 }),
      call: async (_query: string, variables?: Record<string, unknown>) => {
        created.push((variables as { input: { issuableId: string; spentAt: string } }).input);

        return { timelogCreate: { errors: [], timelog: { id: `gid://gitlab/Timelog/${created.length}` } } };
      },
    };
    const result = await confirmMonthApply({ days: [{ date: '2026-12-02', entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 2 }] }, { date: '2026-12-03', entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 8 }] }] }, deps);

    expect(result.days.map((day) => [day.date, day.results[0].ok, day.results[0].timelogId])).toEqual([['2026-12-02', true, 'gid://gitlab/Timelog/1'], ['2026-12-03', true, 'gid://gitlab/Timelog/2']]);
    expect(created.map((entry) => entry.spentAt)).toEqual(['2026-12-02T12:00:00Z', '2026-12-03T12:00:00Z']);

    await expect(confirmMonthApply({ days: [{ date: '2026-12-02', entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 2 }] }, { date: '2026-12-18', entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 2 }] }] }, deps)).rejects.toThrow('будущий');
    expect(created).toHaveLength(2);
  });
});

describe('handleApplyMonthDrafts', () => {
  it('turns away a request that is not JSON', async () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };

    await handleApplyMonthDrafts({ is: () => false } as never, res as never);

    expect(res.status).toHaveBeenCalledWith(415);
  });
});
