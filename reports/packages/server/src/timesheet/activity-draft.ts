import type { TimesheetDraftItemType, TimesheetDraftType } from '@reports/shared';

// A draft of what to log for one day, made from what GitLab says the owner did that day: pushes, merge requests, issues, comments. It only SUGGESTS —
// nothing is logged until the person has looked at the hours and confirmed (timesheet/draft-handler.ts). The hours are the day's shortfall (the calendar's
// norm minus what is already logged), spread over what was touched by how much happened there, in quarter hours.

export const QUARTER = 0.25;
export const MAX_ITEMS = 8;

// The fields of a GitLab event this reads (GET /users/:id/events); everything else is ignored.
export interface GitlabEvent {
  action_name?: string;
  target_type?: string | null;
  target_id?: number | null;
  target_iid?: number | null;
  target_title?: string | null;
  project_id?: number | null;
  created_at?: string;
  note?: { noteable_type?: string; noteable_iid?: number | null; noteable_id?: number | null } | null;
  push_data?: { commit_count?: number; ref?: string | null; ref_type?: string | null; commit_title?: string | null; action?: string } | null;
}

type Kind = 'Issue' | 'MergeRequest';

interface Touch {
  projectId: number;
  kind: Kind;
  iid: number;
  title: string;
  weight: number;
  reasons: Set<string>;
}

const key = (projectId: number, kind: Kind, iid: number) => `${projectId}:${kind}:${iid}`;

// «123-fix-login», «feature/123-x», «fix/#123», «123» — the number a branch is named after (an issue's iid, by GitLab's own «create branch» convention).
export function issueIidFromRef(ref: string | null | undefined): number | null {
  const match = /(?:^|[/_-])#?(\d{1,6})(?=$|[/_-])/.exec(ref ?? '');

  return match ? Number(match[1]) : null;
}

const issueIidFromTitle = (title: string | null | undefined) => {
  const match = /#(\d{1,6})\b/.exec(title ?? '');

  return match ? Number(match[1]) : null;
};

function touchOf(event: GitlabEvent): { kind: Kind; iid: number; title: string; weight: number; reason: string } | null {
  const action = event.action_name ?? '';

  if (event.target_type === 'Issue' && event.target_iid) {
    const heavy = /opened|closed|reopened/.test(action);

    return { kind: 'Issue', iid: event.target_iid, title: event.target_title ?? '', weight: heavy ? 2 : 1, reason: heavy ? `задача: ${action}` : 'задача' };
  }

  if (event.target_type === 'MergeRequest' && event.target_iid) {
    const heavy = /opened|accepted|merged|approved|closed/.test(action);

    return { kind: 'MergeRequest', iid: event.target_iid, title: event.target_title ?? '', weight: heavy ? 2 : 1, reason: heavy ? `MR: ${action}` : 'MR' };
  }

  const noteable = event.note;

  if (noteable?.noteable_iid && (noteable.noteable_type === 'Issue' || noteable.noteable_type === 'MergeRequest')) {
    return { kind: noteable.noteable_type, iid: noteable.noteable_iid, title: '', weight: 0.5, reason: 'комментарий' };
  }

  const push = event.push_data;

  if (push && push.ref_type !== 'tag' && push.action !== 'removed') {
    const iid = issueIidFromRef(push.ref) ?? issueIidFromTitle(push.commit_title);

    if (iid) return { kind: 'Issue', iid, title: '', weight: Math.min(Math.max(push.commit_count ?? 1, 1), 5), reason: `коммитов: ${push.commit_count ?? 1}` };
  }

  return null;
}

// Largest remainder in quarter hours, so the parts add up to the day's shortfall (to the nearest quarter) and none is below a quarter.
function allocate(weights: number[], totalHours: number): number[] {
  const quarters = Math.round(totalHours / QUARTER);

  if (quarters <= 0 || weights.length === 0) return weights.map(() => 0);

  const count = Math.min(weights.length, quarters);
  const used = weights.slice(0, count);
  const sum = used.reduce((a, b) => a + b, 0);
  const exact = used.map((weight) => (weight / sum) * quarters);
  const parts = exact.map((value) => Math.max(Math.floor(value), 1));
  let left = quarters - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((value, index) => ({ index, frac: value - Math.floor(value) })).sort((a, b) => b.frac - a.frac);

  for (let step = 0; left > 0; step = (step + 1) % order.length) {
    parts[order[step].index] += 1;
    left -= 1;
  }

  return [...parts.map((part) => part * QUARTER), ...weights.slice(count).map(() => 0)];
}

export interface DraftInput {
  date: string;
  /** What the calendar expects that day, and what is already logged (from the undertime view). */
  expected: number;
  logged: number;
  events: GitlabEvent[];
}

export function buildTimesheetDraft({ date, expected, logged, events }: DraftInput): TimesheetDraftType {
  const missing = Math.max(Math.round((expected - logged) / QUARTER) * QUARTER, 0);
  const touches = new Map<string, Touch>();
  let activities = 0;

  for (const event of events) {
    if (!event.project_id) continue;

    const touch = touchOf(event);

    if (!touch) continue;

    activities += 1;

    const id = key(event.project_id, touch.kind, touch.iid);
    const existing = touches.get(id) ?? { projectId: event.project_id, kind: touch.kind, iid: touch.iid, title: '', weight: 0, reasons: new Set<string>() };

    existing.weight += touch.weight;
    existing.title = existing.title || touch.title;
    existing.reasons.add(touch.reason);
    touches.set(id, existing);
  }

  const ranked = [...touches.values()].sort((a, b) => b.weight - a.weight || a.iid - b.iid).slice(0, MAX_ITEMS);
  const hours = allocate(ranked.map((touch) => touch.weight), missing);
  const items: TimesheetDraftItemType[] = ranked.map((touch, index) => ({
    projectId: touch.projectId,
    kind: touch.kind,
    iid: touch.iid,
    title: touch.title,
    hours: hours[index],
    reasons: [...touch.reasons],
  }));

  return { date, expected, logged, missing, activities, items: items.filter((item) => item.hours > 0) };
}
