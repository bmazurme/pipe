import type { Request, Response } from 'express';
import type { TimesheetApplyResultType, TimesheetDraftType, TimesheetUndoResultType } from '@reports/shared';

import { withStream } from '../utils/stream';
import { buildTimesheetDraft } from './activity-draft';
import { applyTimesheetDraft, assertDate, fetchEventsOfDay, fillTitles, parseEntries, type RestGet } from './gitlab-activity';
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
