import type { Request, Response } from 'express';
import type { TimesheetApplyEntryType, TimesheetApplyResultType, TimesheetDraftType, TimesheetMonthApplyResultType, TimesheetMonthDraftType, TimesheetUndoResultType } from '@reports/shared';

import { withStream } from '../utils/stream';
import { buildTimesheetDraft } from './activity-draft';
import { applyTimesheetDraft, assertDate, fetchEventsOfDay, fillTitles, parseEntries, realGet, type RestGet } from './gitlab-activity';
import { computeUndertime } from './handler';
import type { GraphqlCall } from './gitlab-timelogs';
import { parseTimelogIds, undoTimesheetDraft } from './undo';

export interface DraftDeps {
  get?: RestGet;
  call?: GraphqlCall;
  now?: Date;
}

// The day's draft: what the calendar expects and what is logged (the undertime view of that day's month), and what GitLab says was done.
export async function computeTimesheetDraft(dateRaw: unknown, deps: DraftDeps = {}): Promise<TimesheetDraftType> {
  const now = deps.now ?? new Date();
  const date = assertDate(dateRaw, now.getTime());
  const view = await computeUndertime({ year: date.slice(0, 4), month: String(Number(date.slice(5, 7))) }, now, deps.call);
  const day = view.days.find((item) => item.date === date);
  // A day with nothing expected and nothing logged is not in the view: nothing is missing on it.
  const expected = day?.expected ?? 0;
  const logged = day?.logged ?? 0;
  const draft = buildTimesheetDraft({ date, expected, logged, events: await fetchEventsOfDay(date, deps.get) });

  return { ...draft, items: await fillTitles(draft.items, deps.get) };
}

// The same GitLab answer is not asked for twice in one request: a month's drafts point at the same few issues day after day.
function memoGet(get: RestGet): RestGet {
  const seen = new Map<string, Promise<unknown>>();

  return (path) => {
    let answer = seen.get(path);

    if (!answer) {
      answer = get(path);
      seen.set(path, answer);
    }

    return answer;
  };
}

// The drafts of every day of the month that is over, short of its norm, and not older than a draft goes back — one request's worth of GitLab calls.
export async function computeMonthDrafts(query: { year?: unknown; month?: unknown }, deps: DraftDeps = {}): Promise<TimesheetMonthDraftType> {
  const now = deps.now ?? new Date();
  const view = await computeUndertime(query as never, now, deps.call);
  const get = memoGet(deps.get ?? realGet);
  const short = view.days.filter((day) => day.past && day.deficit > 0);
  const days: TimesheetDraftType[] = [];
  let skippedOld = 0;

  for (const day of short) {
    try {
      assertDate(day.date, now.getTime());
    } catch {
      skippedOld += 1;
      continue;
    }

    const draft = buildTimesheetDraft({ date: day.date, expected: day.expected, logged: day.logged, events: await fetchEventsOfDay(day.date, get) });

    days.push({ ...draft, items: await fillTitles(draft.items, get) });
  }

  return { year: view.year, month: view.month, days, skippedOld };
}

export const MAX_MONTH_DAYS = 31;
export const MAX_MONTH_ENTRIES = 200;

// Everything is checked before the first write: a bad request logs nothing, rather than half of a month.
export function parseMonthApply(body: unknown, now: number = Date.now()): { date: string; entries: TimesheetApplyEntryType[] }[] {
  const { days } = (body ?? {}) as { days?: unknown };

  if (!Array.isArray(days) || days.length === 0) throw new Error('Нечего списывать: список дней пуст');
  if (days.length > MAX_MONTH_DAYS) throw new Error(`За раз можно списать не больше ${MAX_MONTH_DAYS} дней`);

  const seen = new Set<string>();
  const parsed = days.map((item: { date?: unknown; entries?: unknown } | null) => {
    const date = assertDate(item?.date, now);

    if (seen.has(date)) throw new Error(`День ${date} указан дважды`);
    seen.add(date);

    return { date, entries: parseEntries(item?.entries) };
  });

  if (parsed.reduce((sum, day) => sum + day.entries.length, 0) > MAX_MONTH_ENTRIES) throw new Error(`За раз можно списать не больше ${MAX_MONTH_ENTRIES} записей`);

  return parsed;
}

export async function confirmMonthApply(body: unknown, deps: DraftDeps = {}): Promise<TimesheetMonthApplyResultType> {
  const parsed = parseMonthApply(body, (deps.now ?? new Date()).getTime());
  const days: TimesheetApplyResultType[] = [];

  // One day after another: GitLab is not hit with a month at once, and the days come back in the order they were asked.
  for (const day of parsed) days.push(await applyTimesheetDraft(day.date, day.entries, deps));

  return { days };
}

export async function confirmTimesheetDraft(body: unknown, deps: DraftDeps = {}): Promise<TimesheetApplyResultType> {
  const { date, entries } = (body ?? {}) as { date?: unknown; entries?: unknown };
  const day = assertDate(date, (deps.now ?? new Date()).getTime());

  return applyTimesheetDraft(day, parseEntries(entries), deps);
}

export async function handleTimesheetDraft(req: Request, res: Response) {
  await withStream(res, 'Timesheet draft', async () => computeTimesheetDraft(req.query.date));
}

// POST: logs time on GitLab, so — like the other writes here — JSON only (a form post from another site cannot carry it).
export async function handleApplyTimesheetDraft(req: Request, res: Response) {
  if (!req.is('application/json')) {
    res.status(415).json({ type: 'error', data: 'Ожидался JSON-запрос' });
    return;
  }

  await withStream(res, 'Apply timesheet draft', async () => confirmTimesheetDraft(req.body));
}

export async function confirmTimesheetUndo(body: unknown, deps: Pick<DraftDeps, 'call'> = {}): Promise<TimesheetUndoResultType> {
  const { ids } = (body ?? {}) as { ids?: unknown };

  return undoTimesheetDraft(parseTimelogIds(ids), deps);
}

// POST: takes back what a draft logged a moment ago. Writes to GitLab, so JSON only, like the apply route.
export async function handleUndoTimesheetDraft(req: Request, res: Response) {
  if (!req.is('application/json')) {
    res.status(415).json({ type: 'error', data: 'Ожидался JSON-запрос' });
    return;
  }

  await withStream(res, 'Undo timesheet draft', async () => confirmTimesheetUndo(req.body));
}

export async function handleMonthDrafts(req: Request, res: Response) {
  await withStream(res, 'Timesheet month drafts', async () => computeMonthDrafts({ year: req.query.year, month: req.query.month }));
}

// POST: logs a whole month's confirmed days. Writes to GitLab, so JSON only.
export async function handleApplyMonthDrafts(req: Request, res: Response) {
  if (!req.is('application/json')) {
    res.status(415).json({ type: 'error', data: 'Ожидался JSON-запрос' });
    return;
  }

  await withStream(res, 'Apply month drafts', async () => confirmMonthApply(req.body));
}
