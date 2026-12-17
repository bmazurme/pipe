import { describe, expect, it } from 'vitest';

import { buildUndertime, expectedHours, weekStart } from './undertime';

const NO_PROPS = { holidays: [], shortDays: [], badDays: [], offDays: [] };
const hours = (map: Record<string, number>) => new Map(Object.entries(map).map(([date, h]) => [date, h * 3600]));

describe('expectedHours', () => {
  it('is 8 on a weekday, 0 on a weekend', () => {
    expect(expectedHours('2026-12-14', NO_PROPS)).toBe(8); // Monday
    expect(expectedHours('2026-12-12', NO_PROPS)).toBe(0); // Saturday
    expect(expectedHours('2026-12-13', NO_PROPS)).toBe(0); // Sunday
  });

  it('is 7 on a short day, 0 on a holiday or an off-day, and 8 on a working Saturday (a «bad day»)', () => {
    const props = { holidays: ['2026-12-15'], shortDays: ['2026-12-16', '2026-12-19'], badDays: ['2026-12-19'], offDays: ['2026-12-17'] };

    expect(expectedHours('2026-12-16', props)).toBe(7);
    expect(expectedHours('2026-12-15', props)).toBe(0);
    expect(expectedHours('2026-12-17', props)).toBe(0);
    expect(expectedHours('2026-12-19', props)).toBe(7); // a short working Saturday
    expect(expectedHours('2026-12-26', { ...props, badDays: ['2026-12-26'] })).toBe(8);
  });
});

describe('weekStart', () => {
  it('is the Monday of the week, Sunday included', () => {
    expect(weekStart('2026-12-14')).toBe('2026-12-14');
    expect(weekStart('2026-12-20')).toBe('2026-12-14');
    expect(weekStart('2026-12-21')).toBe('2026-12-21');
  });
});

describe('buildUndertime', () => {
  // December 2026: 23 working days = 184 h (Dec 1 is a Tuesday; the 31st is a Thursday).
  const base = { year: 2026, month: 12, props: NO_PROPS };

  it('counts the norm from the calendar and what is logged, ignoring days off with nothing on them', () => {
    const view = buildUndertime({ ...base, spentSeconds: hours({ '2026-12-01': 8, '2026-12-02': 6 }), today: '2026-12-10' });

    expect(view.norm).toBe(23 * 8);
    expect(view.logged).toBe(14);
    expect(view.deficit).toBe(23 * 8 - 14);
    expect(view.days.every((day) => day.expected > 0)).toBe(true);
  });

  it('lists the days that are over and short, with the gap — today is not over yet', () => {
    const view = buildUndertime({ ...base, spentSeconds: hours({ '2026-12-01': 8, '2026-12-02': 6, '2026-12-03': 0 }), today: '2026-12-04' });

    expect(view.missedDays).toEqual(['2026-12-02', '2026-12-03']);
    expect(view.missed).toBe(2 + 8);
    expect(view.days.find((day) => day.date === '2026-12-04')).toMatchObject({ past: false, deficit: 8 });
  });

  it('adds the gaps of the days that are over per week, and leaves out a week without any', () => {
    const view = buildUndertime({
      ...base,
      spentSeconds: hours({ '2026-12-01': 8, '2026-12-02': 8, '2026-12-03': 8, '2026-12-04': 8, '2026-12-07': 4, '2026-12-08': 8, '2026-12-09': 8, '2026-12-10': 8, '2026-12-11': 8 }),
      today: '2026-12-12',
    });

    expect(view.weeks).toEqual([{ start: '2026-12-07', expected: 40, logged: 36, deficit: 4 }]);
  });

  it('extra time on one day does not cancel another day’s gap in «missed», but does in the month deficit', () => {
    const view = buildUndertime({ ...base, spentSeconds: hours({ '2026-12-01': 12, '2026-12-02': 4 }), today: '2026-12-03' });

    expect(view.missed).toBe(4);
    expect(view.logged).toBe(16);
    expect(view.deficit).toBe(23 * 8 - 16);
  });

  it('keeps time logged on a day off, as extra', () => {
    const view = buildUndertime({ ...base, spentSeconds: hours({ '2026-12-12': 3 }), today: '2026-12-20' });

    expect(view.days.find((day) => day.date === '2026-12-12')).toEqual({ date: '2026-12-12', expected: 0, logged: 3, deficit: 0, past: true });
    expect(view.logged).toBe(3);
  });

  it('says what a remaining day has to carry, and reminds when ≤ 3 working days are left and the norm is not reached', () => {
    const early = buildUndertime({ ...base, spentSeconds: hours({}), today: '2026-12-01' });

    expect(early.remainingWorkDays).toBe(23);
    expect(early.perDayToCatchUp).toBe(8);
    expect(early.reminder).toBe(false);

    const late = buildUndertime({ ...base, spentSeconds: hours({ '2026-12-01': 8 }), today: '2026-12-29' });

    expect(late.remainingWorkDays).toBe(3); // 29, 30, 31
    expect(late.perDayToCatchUp).toBe(Math.round(((23 * 8 - 8) / 3) * 100) / 100);
    expect(late.reminder).toBe(true);
  });

  it('does not remind once the norm is reached, nor for a month that is already over', () => {
    const everyWorkday = Object.fromEntries(
      Array.from({ length: 31 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`)
        .filter((date) => expectedHours(date, NO_PROPS) > 0)
        .map((date) => [date, 8]),
    );
    const done = buildUndertime({ ...base, spentSeconds: hours(everyWorkday), today: '2026-12-30' });

    expect(done.deficit).toBe(0);
    expect(done.reminder).toBe(false);

    const over = buildUndertime({ ...base, spentSeconds: hours({}), today: '2027-01-05' });

    expect(over.remainingWorkDays).toBe(0);
    expect(over.perDayToCatchUp).toBeNull();
    expect(over.reminder).toBe(false);
  });
});
