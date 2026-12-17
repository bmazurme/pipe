import { describe, expect, it } from 'vitest';

import { buildTimesheetDraft, type GitlabEvent, issueIidFromRef, MAX_ITEMS } from './activity-draft';

const base = { date: '2026-12-10', expected: 8, logged: 0 };
const push = (iid: number, commits: number, project = 1): GitlabEvent => ({ project_id: project, action_name: 'pushed to', push_data: { commit_count: commits, ref: `${iid}-fix`, ref_type: 'branch', action: 'pushed' } });
const issue = (iid: number, action: string, title = 'Задача', project = 1): GitlabEvent => ({ project_id: project, action_name: action, target_type: 'Issue', target_iid: iid, target_title: title });
const comment = (iid: number, project = 1): GitlabEvent => ({ project_id: project, action_name: 'commented on', target_type: 'Note', note: { noteable_type: 'Issue', noteable_iid: iid } });

describe('issueIidFromRef', () => {
  it('reads the number a branch is named after', () => {
    expect(issueIidFromRef('123-fix-login')).toBe(123);
    expect(issueIidFromRef('feature/45-add-x')).toBe(45);
    expect(issueIidFromRef('fix/#7')).toBe(7);
    expect(issueIidFromRef('bugfix_88_y')).toBe(88);
  });

  it('finds nothing in a branch with no number, or a number that is part of a word', () => {
    expect(issueIidFromRef('main')).toBeNull();
    expect(issueIidFromRef('release-candidate')).toBeNull();
    expect(issueIidFromRef('v2')).toBeNull();
    expect(issueIidFromRef(null)).toBeNull();
  });
});

describe('buildTimesheetDraft', () => {
  it('spreads the day\'s shortfall over what was touched, by how much happened there, in quarter hours that add up', () => {
    const draft = buildTimesheetDraft({
      ...base,
      logged: 2,
      events: [push(10, 3), push(10, 1), issue(20, 'closed', 'Закрыли'), comment(30)],
    });

    expect(draft.missing).toBe(6);
    expect(draft.activities).toBe(4);
    expect(draft.items.map((item) => item.iid)).toEqual([10, 20, 30]);
    expect(draft.items.reduce((sum, item) => sum + item.hours, 0)).toBe(6);
    expect(draft.items.every((item) => (item.hours * 4) % 1 === 0 && item.hours >= 0.25)).toBe(true);
    expect(draft.items[0].hours).toBeGreaterThan(draft.items[2].hours);
    expect(draft.items[0].reasons).toEqual(['коммитов: 3', 'коммитов: 1']);
    expect(draft.items[1]).toMatchObject({ title: 'Закрыли', kind: 'Issue' });
  });

  it('is empty when the day is already complete, or there is nothing it can link to an issue', () => {
    expect(buildTimesheetDraft({ ...base, logged: 8, events: [push(10, 3)] }).items).toEqual([]);
    expect(buildTimesheetDraft({ ...base, events: [{ project_id: 1, action_name: 'pushed to', push_data: { commit_count: 2, ref: 'main', ref_type: 'branch' } }] }).items).toEqual([]);
    expect(buildTimesheetDraft({ ...base, events: [] })).toMatchObject({ missing: 8, activities: 0, items: [] });
  });

  it('takes the same issue number in two projects as two things', () => {
    const draft = buildTimesheetDraft({ ...base, events: [push(5, 1, 1), push(5, 1, 2)] });

    expect(draft.items.map((item) => item.projectId).sort()).toEqual([1, 2]);
  });

  it('reads a merge request, a comment on one, and an issue number written in a commit title', () => {
    const draft = buildTimesheetDraft({
      ...base,
      events: [
        { project_id: 1, action_name: 'accepted', target_type: 'MergeRequest', target_iid: 9, target_title: 'MR' },
        { project_id: 1, action_name: 'commented on', target_type: 'Note', note: { noteable_type: 'MergeRequest', noteable_iid: 9 } },
        { project_id: 1, action_name: 'pushed to', push_data: { commit_count: 1, ref: 'main', ref_type: 'branch', commit_title: 'fix #77 crash' } },
      ],
    });

    expect(draft.items.map((item) => [item.kind, item.iid])).toEqual([['MergeRequest', 9], ['Issue', 77]]);
  });

  it('ignores tags, deleted branches and events without a project', () => {
    const draft = buildTimesheetDraft({
      ...base,
      events: [
        { project_id: 1, action_name: 'pushed new', push_data: { commit_count: 1, ref: '12-x', ref_type: 'tag' } },
        { project_id: 1, action_name: 'deleted', push_data: { commit_count: 0, ref: '13-x', ref_type: 'branch', action: 'removed' } },
        { action_name: 'closed', target_type: 'Issue', target_iid: 14 },
      ],
    });

    expect(draft.activities).toBe(0);
  });

  it('keeps the most worked-on items when there are too many, and never gives the day more than it is short by', () => {
    const events = Array.from({ length: 20 }, (_, index) => push(100 + index, 1 + (index % 4)));
    const draft = buildTimesheetDraft({ ...base, events });

    expect(draft.items.length).toBeLessThanOrEqual(MAX_ITEMS);
    expect(draft.items.reduce((sum, item) => sum + item.hours, 0)).toBe(8);
  });

  it('gives a quarter hour at least, and only as many items as there are quarters', () => {
    const draft = buildTimesheetDraft({ ...base, logged: 7.5, events: [push(1, 5), push(2, 1), push(3, 1)] });

    expect(draft.missing).toBe(0.5);
    expect(draft.items.map((item) => item.hours)).toEqual([0.25, 0.25]);
  });
});
