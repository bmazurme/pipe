import type { UndertimeDayType, UndertimeType, UndertimeWeekType } from '@reports/shared';

import type { YearProps } from '../counts/props';

export const FULL_DAY_HOURS = 8;
export const SHORT_DAY_HOURS = 7;
// «Заканчивается месяц»: so many working days left (today included) and still short of the norm — time to remind.
export const REMINDER_WORKDAYS_LEFT = 3;

const pad = (value: number) => String(value).padStart(2, '0');
const dateKey = (year: number, month: number, day: number) => `${year}-${pad(month)}-${pad(day)}`;
const round = (value: number) => Math.round(value * 100) / 100;

// What the day is worth by the calendar the report page counts with (utils/count-work-and-short-days.ts): a weekday is 8 hours, a short
// day 7, a holiday or an off-day 0; a weekend is 0 unless it is a «bad day» (a working Saturday/Sunday).
export function expectedHours(date: string, props: Pick<YearProps, 'holidays' | 'shortDays' | 'badDays' | 'offDays'>): number {
  const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay();
  const weekend = dayOfWeek === 0 || dayOfWeek === 6;

  if (weekend) {
    if (!props.badDays.includes(date)) return 0;
  } else if (props.holidays.includes(date) || props.offDays.includes(date)) {
    return 0;
  }

  return props.shortDays.includes(date) ? SHORT_DAY_HOURS : FULL_DAY_HOURS;
}

// Monday of the week the date falls in.
export function weekStart(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  const back = (parsed.getUTCDay() + 6) % 7;

  parsed.setUTCDate(parsed.getUTCDate() - back);

  return parsed.toISOString().slice(0, 10);
}

export interface UndertimeInput {
  year: number;
  /** 1–12 */
  month: number;
  /** Seconds logged per YYYY-MM-DD (days outside the month are ignored). */
  spentSeconds: ReadonlyMap<string, number>;
  props: Pick<YearProps, 'holidays' | 'shortDays' | 'badDays' | 'offDays'>;
  /** Today as YYYY-MM-DD: a day is «over» only after it. */
  today: string;
}

export function buildUndertime({ year, month, spentSeconds, props, today }: UndertimeInput): UndertimeType {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days: UndertimeDayType[] = [];

  for (let day = 1; day <= daysInMonth; day++) {
    const date = dateKey(year, month, day);
    const expected = expectedHours(date, props);
    const logged = round((spentSeconds.get(date) ?? 0) / 3600);

    // A day with nothing expected and nothing logged says nothing; one with time logged on a day off stays (it is extra, and shown).
    if (expected === 0 && logged === 0) continue;

    days.push({ date, expected, logged, deficit: round(Math.max(expected - logged, 0)), past: date < today });
  }

  const norm = days.reduce((sum, day) => sum + day.expected, 0);
  const logged = round(days.reduce((sum, day) => sum + day.logged, 0));
  const missedDays = days.filter((day) => day.past && day.deficit > 0);
  const weeks = new Map<string, UndertimeWeekType>();

  for (const day of days) {
    const key = weekStart(day.date);
    const week = weeks.get(key) ?? { start: key, expected: 0, logged: 0, deficit: 0 };

    week.expected += day.expected;
    week.logged = round(week.logged + day.logged);
    // Only days that are over count towards a week's deficit: today's hours may still be logged.
    if (day.past) week.deficit = round(week.deficit + day.deficit);
    weeks.set(key, week);
  }

  const remainingWorkDays = days.filter((day) => !day.past && day.expected > 0).length;
  const deficit = round(Math.max(norm - logged, 0));

  return {
    year,
    month,
    norm,
    logged,
    deficit,
    // What the days that are already over are short by (a day logged with extra hours does not cancel another day's gap here).
    missed: round(missedDays.reduce((sum, day) => sum + day.deficit, 0)),
    missedDays: missedDays.map((day) => day.date),
    weeks: [...weeks.values()].filter((week) => week.deficit > 0),
    remainingWorkDays,
    // How much a day has to carry from now to still close the month at the norm.
    perDayToCatchUp: remainingWorkDays > 0 ? round(deficit / remainingWorkDays) : null,
    reminder: deficit > 0 && remainingWorkDays <= REMINDER_WORKDAYS_LEFT && today <= dateKey(year, month, daysInMonth),
    days,
  };
}
