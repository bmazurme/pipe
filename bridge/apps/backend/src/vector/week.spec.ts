import { localParts, parseWeekday, weekKey } from './week';

describe('weekKey', () => {
  it('numbers ISO weeks (Monday first)', () => {
    expect(weekKey('2026-12-14')).toBe('2026-W51');
    expect(weekKey('2026-12-20')).toBe('2026-W51');
    expect(weekKey('2026-12-21')).toBe('2026-W52');
  });

  it('puts the days around New Year in the week that owns their Thursday', () => {
    expect(weekKey('2026-12-31')).toBe('2026-W53');
    expect(weekKey('2027-01-03')).toBe('2026-W53');
    expect(weekKey('2027-01-04')).toBe('2027-W01');
    expect(weekKey('2025-12-29')).toBe('2026-W01');
  });
});

describe('localParts', () => {
  it('reads the date, hour and weekday in the owner’s zone, not the server’s', () => {
    // 2026-12-20 22:30 UTC is already Monday 01:30 in Moscow.
    const parts = localParts(new Date('2026-12-20T22:30:00Z'), 'Europe/Moscow');

    expect(parts).toEqual({ date: '2026-12-21', hour: 1, weekday: 1 });
    expect(localParts(new Date('2026-12-20T22:30:00Z'), 'UTC')).toEqual({
      date: '2026-12-20',
      hour: 22,
      weekday: 7,
    });
  });
});

describe('parseWeekday', () => {
  it('takes numbers and Russian names', () => {
    expect(parseWeekday('1')).toBe(1);
    expect(parseWeekday('пн')).toBe(1);
    expect(parseWeekday('Воскресенье')).toBe(7);
    expect(parseWeekday('8')).toBeNull();
    expect(parseWeekday('abc')).toBeNull();
  });
});
