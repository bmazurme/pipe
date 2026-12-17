import { describe, expect, it, vi } from 'vitest';

vi.mock('../settings/props', () => ({ getSettings: () => ({ gitlabUrl: 'https://git.example/api/v4', privateToken: 't', userId: '42' }) }));

import { forgetTimelogs, undoTimesheetDraft } from './undo';
import { applyTimesheetDraft, assertDate, durationOf, fetchEventsOfDay, fillTitles, parseEntries } from './gitlab-activity';

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

describe('assertDate', () => {
  it('accepts a past day and today, and refuses the future, an old day and nonsense', () => {
    expect(assertDate('2026-12-10', NOW)).toBe('2026-12-10');
    expect(assertDate('2026-12-17', NOW)).toBe('2026-12-17');
    expect(() => assertDate('2026-12-18', NOW)).toThrow('будущий');
    expect(() => assertDate('2026-08-01', NOW)).toThrow('два месяца');
    expect(() => assertDate('10.12.2026', NOW)).toThrow('ГГГГ-ММ-ДД');
    expect(() => assertDate(undefined, NOW)).toThrow('ГГГГ-ММ-ДД');
    expect(() => assertDate('2026-13-45', NOW)).toThrow('ГГГГ-ММ-ДД');
  });
});

describe('durationOf', () => {
  it('writes hours the way GitLab reads them', () => {
    expect(durationOf(1.5)).toBe('1h30m');
    expect(durationOf(0.25)).toBe('15m');
    expect(durationOf(2)).toBe('2h');
    expect(durationOf(8.75)).toBe('8h45m');
  });
});

describe('parseEntries', () => {
  const entry = { projectId: 5, kind: 'Issue', iid: 7, hours: 1.5 };

  it('accepts a sound list and rounds hours to quarters', () => {
    expect(parseEntries([{ ...entry, hours: 1.4 }])).toEqual([{ ...entry, hours: 1.5 }]);
  });

  it('refuses what must never reach GitLab: empty, too many, bad ids, bad kind, hours out of range, a day of more than 16 hours', () => {
    expect(() => parseEntries([])).toThrow('пуст');
    expect(() => parseEntries('x')).toThrow('пуст');
    expect(() => parseEntries(Array.from({ length: 21 }, () => entry))).toThrow('не больше 20');
    expect(() => parseEntries([{ ...entry, projectId: 0 }])).toThrow('проекта');
    expect(() => parseEntries([{ ...entry, iid: 1.5 }])).toThrow('проекта');
    expect(() => parseEntries([{ ...entry, kind: 'Epic' }])).toThrow('задачей или MR');
    expect(() => parseEntries([{ ...entry, hours: 0.1 }])).toThrow('Часы');
    expect(() => parseEntries([{ ...entry, hours: 13 }])).toThrow('Часы');
    expect(() => parseEntries([{ ...entry, hours: '2' }])).toThrow('Часы');
    expect(() => parseEntries([{ ...entry, hours: 10 }, { ...entry, hours: 7 }])).toThrow('16');
    expect(() => parseEntries([null])).toThrow();
  });
});

describe('fetchEventsOfDay', () => {
  it('asks for the day between its neighbours, of the configured user, and keeps only that day\'s events', async () => {
    const paths: string[] = [];
    const events = await fetchEventsOfDay('2026-12-10', async (path) => {
      paths.push(path);

      return [{ created_at: '2026-12-10T08:00:00Z', project_id: 1 }, { created_at: '2026-12-11T00:30:00Z', project_id: 1 }];
    });

    expect(paths).toEqual(['/users/42/events?after=2026-12-09&before=2026-12-11&per_page=100&page=1']);
    expect(events).toHaveLength(1);
  });

  it('reads the next page while pages are full, and stops at a short one', async () => {
    const full = Array.from({ length: 100 }, () => ({ created_at: '2026-12-10T08:00:00Z', project_id: 1 }));
    const paths: string[] = [];
    const events = await fetchEventsOfDay('2026-12-10', async (path) => {
      paths.push(path);

      return paths.length === 1 ? full : [{ created_at: '2026-12-10T09:00:00Z', project_id: 2 }];
    });

    expect(paths).toHaveLength(2);
    expect(events).toHaveLength(101);
  });
});

describe('fillTitles', () => {
  it('fetches the title of an item that has none, keeps one that has, and survives a failing lookup', async () => {
    const items = [
      { projectId: 1, kind: 'Issue' as const, iid: 1, title: '', hours: 1, reasons: [] },
      { projectId: 1, kind: 'Issue' as const, iid: 2, title: 'Есть', hours: 1, reasons: [] },
      { projectId: 1, kind: 'MergeRequest' as const, iid: 3, title: '', hours: 1, reasons: [] },
    ];
    const paths: string[] = [];
    const filled = await fillTitles(items, async (path) => {
      paths.push(path);
      if (path.includes('merge_requests')) throw new Error('404');

      return { title: 'Найдена' };
    });

    expect(filled.map((item) => item.title)).toEqual(['Найдена', 'Есть', '']);
    expect(paths).toEqual(['/projects/1/issues/1', '/projects/1/merge_requests/3']);
  });
});

describe('applyTimesheetDraft and undo', () => {
  it('remembers what it logged, so that exactly that can be taken back', async () => {
    forgetTimelogs();

    const result = await applyTimesheetDraft('2026-12-10', [{ projectId: 1, kind: 'Issue', iid: 7, hours: 1 }], {
      get: async () => ({ id: 1 }),
      call: async () => ({ timelogCreate: { errors: [], timelog: { id: 'gid://gitlab/Timelog/55' } } }),
    });
    const id = result.results[0].timelogId as string;
    const undone = await undoTimesheetDraft([id], { call: async () => ({ timelogDelete: { errors: [] } }) });

    expect(undone.results).toEqual([{ id, ok: true }]);
  });
});

describe('applyTimesheetDraft', () => {
  it('logs each entry on its issue for that day, with GitLab\'s own duration, and says which went in and which did not', async () => {
    const calls: { query: string; variables: unknown }[] = [];
    const result = await applyTimesheetDraft(
      '2026-12-10',
      [
        { projectId: 1, kind: 'Issue', iid: 7, hours: 1.5 },
        { projectId: 1, kind: 'MergeRequest', iid: 8, hours: 0.25 },
        { projectId: 1, kind: 'Issue', iid: 9, hours: 1 },
      ],
      {
        get: async (path) => {
          if (path.endsWith('/issues/9')) throw new Error('404');

          return { id: path.includes('merge_requests') ? 800 : 700 };
        },
        call: async (query, variables) => {
          calls.push({ query, variables });

          return { timelogCreate: { errors: [], timelog: { id: `gid://gitlab/Timelog/${calls.length}` } } };
        },
      },
    );

    expect(result.date).toBe('2026-12-10');
    expect(result.results.map((entry) => entry.ok)).toEqual([true, true, false]);
    expect(result.results[2].error).toBe('404');
    expect(calls).toHaveLength(2);
    expect(result.results.map((entry) => entry.timelogId)).toEqual(['gid://gitlab/Timelog/1', 'gid://gitlab/Timelog/2', undefined]);
    expect(calls[0].variables).toEqual({
      input: { issuableId: 'gid://gitlab/Issue/700', timeSpent: '1h30m', spentAt: '2026-12-10T12:00:00Z', summary: 'reports: по активности за день' },
    });
    expect(calls[1].variables).toMatchObject({ input: { issuableId: 'gid://gitlab/MergeRequest/800', timeSpent: '15m' } });
  });

  it('reports the errors GitLab itself gives for an entry, and carries on', async () => {
    const result = await applyTimesheetDraft(
      '2026-12-10',
      [{ projectId: 1, kind: 'Issue', iid: 7, hours: 1 }, { projectId: 1, kind: 'Issue', iid: 8, hours: 1 }],
      {
        get: async () => ({ id: 1 }),
        call: async (_query, variables) =>
          (variables as { input: { issuableId: string } }).input.issuableId === 'gid://gitlab/Issue/1' && result_first++ === 0
            ? { timelogCreate: { errors: ['Time spent is invalid'] } }
            : { timelogCreate: { errors: [] } },
      },
    );

    expect(result.results.map((entry) => entry.ok)).toEqual([false, true]);
    expect(result.results[0].error).toBe('Time spent is invalid');
  });
});

let result_first = 0;
