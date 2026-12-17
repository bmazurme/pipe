import type { Request, Response } from 'express';
import type { UndertimeType } from '@reports/shared';

import { getProps } from '../counts/props';
import { withStream } from '../utils/stream';
import { fetchSpentByDay, type GraphqlCall } from './gitlab-timelogs';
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

export async function handleUndertime(req: Request, res: Response) {
  await withStream(res, 'Undertime', async () => computeUndertime(req.query));
}
