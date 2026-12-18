// The owner's local calendar: the date, hour and weekday in their time zone, and the ISO week a date belongs to. A sprint is «one per week», and which week
// it is must not depend on the server's time zone (the leader may move between machines).

export interface LocalParts {
  /** `YYYY-MM-DD` in the zone. */
  date: string;
  hour: number;
  /** 1 = Monday … 7 = Sunday. */
  weekday: number;
}

const WEEKDAYS: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

export function localParts(now: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(now);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? '';

  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
    weekday: WEEKDAYS[get('weekday')] ?? 1,
  };
}

/** The ISO week (`YYYY-Www`, weeks start on Monday) of a `YYYY-MM-DD` date. */
export function weekKey(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const at = new Date(Date.UTC(year, month - 1, day));
  // The Thursday of this week decides which year the week belongs to.
  const dayOfWeek = at.getUTCDay() || 7;

  at.setUTCDate(at.getUTCDate() + 4 - dayOfWeek);

  const first = Date.UTC(at.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((at.getTime() - first) / 86_400_000 + 1) / 7);

  return `${at.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

// Two-letter starts of the abbreviations and of the full names: пн/по(недельник), вт, ср, чт/че(тверг), пт/пя(тница), сб/су(бота), вс/во(скресенье).
const NAMES: Record<string, number> = {
  пн: 1,
  по: 1,
  вт: 2,
  ср: 3,
  чт: 4,
  че: 4,
  пт: 5,
  пя: 5,
  сб: 6,
  су: 6,
  вс: 7,
  во: 7,
};

export const WEEKDAY_TITLES = [
  '',
  'понедельник',
  'вторник',
  'среду',
  'четверг',
  'пятницу',
  'субботу',
  'воскресенье',
];

/** `1`…`7` or `пн`…`вс` → the weekday number; null when it is neither. */
export function parseWeekday(word: string): number | null {
  const lower = word.trim().toLowerCase();

  if (/^[1-7]$/.test(lower)) return Number(lower);

  return NAMES[lower.slice(0, 2)] ?? null;
}
