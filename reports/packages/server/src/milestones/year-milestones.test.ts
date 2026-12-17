import { describe, it, expect } from 'vitest';

import { parseYear, yearMilestones } from './year-milestones';

describe('yearMilestones', () => {
  it('gives 13 milestones for 2027: the year and one per month, named as the owner asked', () => {
    const titles = yearMilestones(2027).map((milestone) => milestone.title);

    expect(titles).toEqual([
      '2027', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06',
      '2027-07', '2027-08', '2027-09', '2027-10', '2027-11', '2027-12',
    ]);
  });

  it('starts and ends each milestone on the dates its name says', () => {
    const byTitle = Object.fromEntries(yearMilestones(2027).map((milestone) => [milestone.title, milestone]));

    expect(byTitle['2027']).toMatchObject({ startDate: '2027-01-01', dueDate: '2027-12-31' });
    expect(byTitle['2027-01']).toMatchObject({ startDate: '2027-01-01', dueDate: '2027-01-31' });
    expect(byTitle['2027-02']).toMatchObject({ startDate: '2027-02-01', dueDate: '2027-02-28' });
    expect(byTitle['2027-04']).toMatchObject({ startDate: '2027-04-01', dueDate: '2027-04-30' });
    expect(byTitle['2027-12']).toMatchObject({ startDate: '2027-12-01', dueDate: '2027-12-31' });
  });

  it('knows leap years', () => {
    const february = (year: number) => yearMilestones(year).find((milestone) => milestone.title === `${year}-02`)!.dueDate;

    expect(february(2028)).toBe('2028-02-29');
    expect(february(2100)).toBe('2100-02-28');
    expect(february(2000)).toBe('2000-02-29');
  });

  it('covers the year without gaps or overlaps: every month starts the day after the previous one ended', () => {
    const months = yearMilestones(2026).slice(1);

    for (let i = 1; i < months.length; i++) {
      const previousEnd = new Date(`${months[i - 1].dueDate}T00:00:00Z`);

      previousEnd.setUTCDate(previousEnd.getUTCDate() + 1);

      expect(previousEnd.toISOString().slice(0, 10)).toBe(months[i].startDate);
    }
  });
});

describe('parseYear', () => {
  it('accepts a number or a numeric string in range', () => {
    expect(parseYear(2027)).toBe(2027);
    expect(parseYear(' 2027 ')).toBe(2027);
  });

  it.each([undefined, null, '', 'abc', 2027.5, 1999, 2101, '20x7'])('refuses %s', (value) => {
    expect(() => parseYear(value)).toThrow('Год должен быть');
  });
});
