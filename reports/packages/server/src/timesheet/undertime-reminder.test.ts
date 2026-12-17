import { describe, expect, it, vi } from 'vitest';
import type { SettingsType } from '@reports/shared';

import { buildUndertime } from './undertime';
import { checkUndertimeReminder, planReminder, type ReminderState } from './undertime-reminder';

vi.mock('../settings/props', () => ({ getSettings: () => ({}) }));

const NO_PROPS = { holidays: [], shortDays: [], badDays: [], offDays: [] };
const hours = (map: Record<string, number>) => new Map(Object.entries(map).map(([date, h]) => [date, h * 3600]));
// December 2026: the 10th is a Thursday.
const view = (logged: Record<string, number>, today = '2026-12-10') => buildUndertime({ year: 2026, month: 12, props: NO_PROPS, spentSeconds: hours(logged), today });
const FULL_BEFORE = { '2026-12-01': 8, '2026-12-02': 8, '2026-12-03': 8, '2026-12-04': 8, '2026-12-07': 8, '2026-12-08': 8, '2026-12-09': 8 };

describe('planReminder', () => {
  it('says nothing before the evening, on a day off, and when everything is logged', () => {
    expect(planReminder(view({}), '2026-12-10', 17)).toBeNull();
    expect(planReminder(view({}, '2026-12-12'), '2026-12-12', 19)).toBeNull(); // a Saturday
    expect(planReminder(view({ ...FULL_BEFORE, '2026-12-10': 8 }), '2026-12-10', 19)).toBeNull();
  });

  it('names today\'s shortfall', () => {
    const plan = planReminder(view({ ...FULL_BEFORE, '2026-12-10': 3 }), '2026-12-10', 18);

    expect(plan?.title).toBe('reports: время не списано');
    expect(plan?.message).toBe('Сегодня списано 3 из 8 ч.');
  });

  it('names the days that are over and still short, even when today is done', () => {
    const plan = planReminder(view({ ...FULL_BEFORE, '2026-12-03': 2, '2026-12-10': 8 }), '2026-12-10', 20);

    expect(plan?.message).toBe('За прошлые дни не хватает 6 ч (дней: 1).');
  });

  it('adds what a day has to carry when the month is nearly over', () => {
    const plan = planReminder(view({}, '2026-12-29'), '2026-12-29', 19);

    expect(plan?.message).toContain('до конца месяца рабочих дней: 3');
    expect(plan?.message).toMatch(/нужно по \d+(,\d)? ч в день/);
  });
});

describe('checkUndertimeReminder', () => {
  const settings = (over: Partial<SettingsType> = {}) => ({ gitlabUrl: 'https://git.example/api/v4', privateToken: 't', ...over }) as SettingsType;

  const make = (over: { settings?: SettingsType; now?: Date; state?: ReminderState; compute?: () => Promise<ReturnType<typeof view>> } = {}) => {
    const notified: string[][] = [];
    let state: ReminderState = over.state ?? { settledOn: null };
    const compute = vi.fn(over.compute ?? (async () => view({ ...FULL_BEFORE, '2026-12-10': 1 })));
    const warn = vi.fn();

    return {
      notified,
      compute,
      warn,
      get state() {
        return state;
      },
      run: () =>
        checkUndertimeReminder({
          now: () => over.now ?? new Date(2026, 11, 10, 19, 0),
          settings: () => over.settings ?? settings(),
          compute,
          notify: (title, message) => void notified.push([title, message]),
          loadState: () => state,
          saveState: (next) => void (state = next),
          warn,
        }),
    };
  };

  it('reminds once a day: the second pass of the same day does not even ask GitLab', async () => {
    const harness = make();

    expect(await harness.run()).toBe('reminded');
    expect(harness.notified).toHaveLength(1);
    expect(harness.state.settledOn).toBe('2026-12-10');

    expect(await harness.run()).toBe('skipped');
    expect(harness.notified).toHaveLength(1);
    expect(harness.compute).toHaveBeenCalledTimes(1);
  });

  it('settles the day without a notification when nothing is missing', async () => {
    const harness = make({ compute: async () => view({ ...FULL_BEFORE, '2026-12-10': 8 }) });

    expect(await harness.run()).toBe('nothing');
    expect(harness.notified).toHaveLength(0);
    expect(harness.state.settledOn).toBe('2026-12-10');
  });

  it('does nothing before 18:00, when switched off, or when GitLab is not set up — and does not ask GitLab', async () => {
    for (const harness of [
      make({ now: new Date(2026, 11, 10, 12, 0) }),
      make({ settings: settings({ undertimeReminder: false }) }),
      make({ settings: settings({ gitlabUrl: '' }) }),
      make({ settings: settings({ privateToken: '' }) }),
    ]) {
      expect(await harness.run()).toBe('skipped');
      expect(harness.compute).not.toHaveBeenCalled();
      expect(harness.notified).toHaveLength(0);
    }
  });

  it('keeps the day open when GitLab cannot be reached, never throws, and tries again on the next pass', async () => {
    let up = false;
    const harness = make({ compute: async () => { if (!up) throw new Error('GitLab недоступен'); return view({ ...FULL_BEFORE }); } });

    expect(await harness.run()).toBe('failed');
    expect(harness.warn).toHaveBeenCalledWith(expect.stringContaining('GitLab недоступен'));
    expect(harness.state.settledOn).toBeNull();

    up = true;
    expect(await harness.run()).toBe('reminded');
  });

  it('reminds again the next day', async () => {
    const harness = make({ state: { settledOn: '2026-12-09' } });

    expect(await harness.run()).toBe('reminded');
  });
});
