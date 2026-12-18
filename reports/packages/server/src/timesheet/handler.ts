import type { Request, Response } from 'express';
import type { TimesheetMonthLogType, UndertimeType } from '@reports/shared';

import { getProps } from '../counts/props';
import { withStream } from '../utils/stream';
import { fetchMonthEntries, fetchSpentByDay, type GraphqlCall } from './gitlab-timelogs';
import { buildUndertime } from './undertime';

const pad = (value: number) => String(value).padStart(2, '0');

// Today as YYYY-MM-DD in the local time of the machine reports runs on (the owner's own day, which is what «the day is over» means).
export const localToday = (now: Date = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export function parsePeriod(query: Request['query'], now: Date = new Date()): { year: number; month: number } {
  const year = query.year === undefined ? now.getFullYear() : Number(query.year);
  const month = query.month === undefined ? now.getMonth() + 1 : Number(query.month);

  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error('Год должен быть целым числом от 2000 до 2100');
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error('Месяц должен быть целым числом от 1 до 12');

  return { year, month };
}

export async function computeUndertime(query: Request['query'], now: Date = new Date(), call?: GraphqlCall): Promise<UndertimeType> {
  const { year, month } = parsePeriod(query, now);
  const spentSeconds = await fetchSpentByDay(year, month, call);

  return buildUndertime({ year, month, spentSeconds, props: getProps(year), today: localToday(now) });
}

// What was actually logged in the month, entry by entry (for the file the month is handed in with). Reads only.
export async function computeMonthLog(query: Request['query'], now: Date = new Date(), call?: GraphqlCall): Promise<TimesheetMonthLogType> {
  const { year, month } = parsePeriod(query, now);
  const entries = await fetchMonthEntries(year, month, call);

  return { year, month, entries, totalHours: Math.round(entries.reduce((sum, entry) => sum + entry.hours, 0) * 100) / 100 };
}

export async function handleMonthLog(req: Request, res: Response) {
  await withStream(res, 'Timesheet month log', async () => computeMonthLog(req.query));
}

export async function handleUndertime(req: Request, res: Response) {
  await withStream(res, 'Undertime', async () => computeUndertime(req.query));
}
