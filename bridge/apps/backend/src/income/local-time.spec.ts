import { localTime } from './local-time';

describe('localTime', () => {
  it('gives the owner’s date, hour, weekday and the Monday of the week in his zone', () => {
    // 2026-12-27 is a Sunday; 22:30 UTC is already Monday 01:30 in Moscow.
    expect(
      localTime(new Date('2026-12-27T22:30:00Z'), 'Europe/Moscow'),
    ).toEqual({ date: '2026-12-28', hour: 1, weekday: 1, week: '2026-12-28' });
    expect(
      localTime(new Date('2026-12-27T10:00:00Z'), 'Europe/Moscow'),
    ).toEqual({ date: '2026-12-27', hour: 13, weekday: 7, week: '2026-12-21' });
  });
});
