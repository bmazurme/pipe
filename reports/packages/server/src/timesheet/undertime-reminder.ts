import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { notify, writeJsonFileSync } from '@pipe/protocol';
import type { SettingsType, UndertimeType } from '@reports/shared';

import { getSettings } from '../settings/props';
import { computeUndertime, localToday } from './handler';

// From this hour of the owner's own day the reminder may fire: the working day is over, the time can still be logged tonight.
export const REMIND_FROM_HOUR = 18;
export const CHECK_EVERY_MS = 30 * 60 * 1000;

const statePath = join(dirname(fileURLToPath(import.meta.url)), 'undertime-reminder-state.json');

export interface ReminderState {
  /** The local day (YYYY-MM-DD) the question was settled on: reminded, or nothing to remind about. */
  settledOn: string | null;
}

const hours = (value: number) => String(Math.round(value * 10) / 10).replace('.', ',');

// What to say, or null when there is nothing to say: only on a working day, only from REMIND_FROM_HOUR, only when time is missing —
// today's own hours, or the days that are already over.
export function planReminder(undertime: UndertimeType, today: string, hour: number): { title: string; message: string } | null {
  if (hour < REMIND_FROM_HOUR) return null;

  const day = undertime.days.find((item) => item.date === today);

  if (!day || day.expected <= 0) return null;

  const parts: string[] = [];

  if (day.deficit > 0) parts.push(`сегодня списано ${hours(day.logged)} из ${hours(day.expected)} ч`);
  if (undertime.missed > 0) parts.push(`за прошлые дни не хватает ${hours(undertime.missed)} ч (дней: ${undertime.missedDays.length})`);

  if (parts.length === 0) return null;

  if (undertime.reminder && undertime.perDayToCatchUp !== null) {
    parts.push(`до конца месяца рабочих дней: ${undertime.remainingWorkDays}, нужно по ${hours(undertime.perDayToCatchUp)} ч в день`);
  }

  const text = parts.join('; ');

  return { title: 'reports: время не списано', message: text.charAt(0).toUpperCase() + text.slice(1) + '.' };
}

export interface ReminderDeps {
  now: () => Date;
  settings: () => SettingsType;
  compute: (now: Date) => Promise<UndertimeType>;
  notify: (title: string, message: string) => void;
  loadState: () => ReminderState;
  saveState: (state: ReminderState) => void;
  warn: (message: string) => void;
}

const defaultDeps: ReminderDeps = {
  now: () => new Date(),
  settings: getSettings,
  compute: (now) => computeUndertime({}, now),
  notify,
  loadState: () => {
    try {
      return existsSync(statePath) ? { settledOn: null, ...(JSON.parse(readFileSync(statePath, 'utf-8')) as Partial<ReminderState>) } : { settledOn: null };
    } catch {
      return { settledOn: null };
    }
  },
  saveState: (state) => writeJsonFileSync(statePath, state),
  warn: (message) => console.warn(message),
};

// One pass: at most one notification a day. A day is settled once the answer is known (reminded, or nothing is missing); when GitLab cannot
// be reached it stays open and the next pass tries again. Never throws.
export async function checkUndertimeReminder(overrides: Partial<ReminderDeps> = {}): Promise<'reminded' | 'nothing' | 'skipped' | 'failed'> {
  const deps = { ...defaultDeps, ...overrides };

  try {
    const settings = deps.settings();

    // Off by the owner, or GitLab is not set up here (a copy of reports that never logs time has nothing to remind about).
    if (settings.undertimeReminder === false || !settings.gitlabUrl || !settings.privateToken) return 'skipped';

    const now = deps.now();

    if (now.getHours() < REMIND_FROM_HOUR) return 'skipped';

    const today = localToday(now);

    if (deps.loadState().settledOn === today) return 'skipped';

    const plan = planReminder(await deps.compute(now), today, now.getHours());

    if (plan) deps.notify(plan.title, plan.message);
    deps.saveState({ settledOn: today });

    return plan ? 'reminded' : 'nothing';
  } catch (error) {
    deps.warn(`Напоминание о недосписанном времени: ${error instanceof Error ? error.message : String(error)}`);

    return 'failed';
  }
}

export function startUndertimeReminder(): void {
  void checkUndertimeReminder();
  setInterval(() => void checkUndertimeReminder(), CHECK_EVERY_MS).unref();
}
