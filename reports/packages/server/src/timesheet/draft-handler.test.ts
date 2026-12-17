import { describe, expect, it, vi } from 'vitest';

vi.mock('../settings/props', () => ({ getSettings: () => ({ gitlabUrl: 'https://git.example/api/v4', privateToken: 't', userId: '42' }) }));
vi.mock('../counts/props', () => ({ getProps: () => ({ holidays: [], shortDays: [], badDays: [], offDays: [] }) }));

const { computeTimesheetDraft, confirmTimesheetDraft, confirmTimesheetUndo, handleApplyTimesheetDraft, handleUndoTimesheetDraft } = await import('./draft-handler');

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
