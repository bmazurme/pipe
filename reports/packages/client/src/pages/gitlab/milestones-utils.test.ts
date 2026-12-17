import { describe, it, expect } from 'vitest';

import { emptyMilestoneForm, formatDate, milestoneFormProblem, toMilestoneInput, yearOptions } from './milestones-utils';

describe('yearOptions', () => {
  it('offers last year, this one and five ahead', () => {
    expect(yearOptions(new Date('2026-06-01')).map((option) => option.value)).toEqual(['2025', '2026', '2027', '2028', '2029', '2030', '2031']);
  });
});

describe('milestoneFormProblem', () => {
  it('needs a title and an order of dates that makes sense', () => {
    expect(milestoneFormProblem(emptyMilestoneForm)).toBe('Укажите название');
    expect(milestoneFormProblem({ ...emptyMilestoneForm, title: 'a', startDate: '2027-02-10', dueDate: '2027-02-01' })).toBe('Дата начала позже даты окончания');
    expect(milestoneFormProblem({ ...emptyMilestoneForm, title: 'a', startDate: '2027-02-01' })).toBeUndefined();
  });
});

describe('toMilestoneInput', () => {
  it('turns an empty date into null, so the server clears it', () => {
    expect(toMilestoneInput({ ...emptyMilestoneForm, title: ' 2027 ', dueDate: '2027-12-31' })).toEqual({
      title: '2027',
      description: '',
      startDate: null,
      dueDate: '2027-12-31',
    });
  });
});

describe('formatDate', () => {
  it('shows day.month.year, and a dash for no date', () => {
    expect(formatDate('2027-03-09')).toBe('09.03.2027');
    expect(formatDate(null)).toBe('—');
  });
});
