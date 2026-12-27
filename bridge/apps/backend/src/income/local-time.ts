// The owner's local date, hour and weekday (1 = Monday … 7) in his time zone, and the Monday of that week — for the schedule and the weekly budget.

export interface LocalTime {
  date: string;
  hour: number;
  weekday: number;
  /** `YYYY-MM-DD` of this week's Monday. */
  week: string;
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

export function localTime(now: Date, timeZone: string): LocalTime {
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
  const date = `${get('year')}-${get('month')}-${get('day')}`;
  const weekday = WEEKDAYS[get('weekday')] ?? 1;
  const monday = new Date(`${date}T00:00:00Z`);

  monday.setUTCDate(monday.getUTCDate() - (weekday - 1));

  return {
    date,
    hour: Number(get('hour')),
    weekday,
    week: monday.toISOString().slice(0, 10),
  };
}
