import type { IncomeSettings, IncomeSettingsPatch } from '../../store/api';

// The settings form keeps numbers as the text the owner typed: an empty minimum means «no limit», a half-typed number must not jump back.
export interface SettingsDraft {
  enabled: boolean;
  hoursPerWeek: string;
  minHourlyRate: string;
  minProjectBudget: string;
  remote: IncomeSettings['remote'];
  models: string[];
  weeklyLlmLimit: string;
  digestHour: string;
  digestSize: string;
  ideasWeekday: string;
  ideasPerRun: string;
}

export const MAX_HOURS_PER_WEEK = 80;
export const MAX_WEEKLY_LLM_LIMIT = 10_000;
export const MAX_DIGEST_SIZE = 20;

const text = (value: number | null) => (value === null ? '' : String(value));

export function draftOf(settings: IncomeSettings): SettingsDraft {
  return {
    enabled: settings.enabled,
    hoursPerWeek: text(settings.hoursPerWeek),
    minHourlyRate: text(settings.minHourlyRate),
    minProjectBudget: text(settings.minProjectBudget),
    remote: settings.remote,
    models: [...settings.models],
    weeklyLlmLimit: text(settings.weeklyLlmLimit),
    digestHour: text(settings.digestHour),
    digestSize: text(settings.digestSize),
    ideasWeekday: text(settings.ideasWeekday),
    ideasPerRun: text(settings.ideasPerRun),
  };
}

const whole = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN);
const optional = (value: string) => (value.trim() === '' ? null : whole(value));

function inRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

export function problemsOf(draft: SettingsDraft): string[] {
  const problems: string[] = [];
  const rate = optional(draft.minHourlyRate);
  const budget = optional(draft.minProjectBudget);

  if (!inRange(whole(draft.hoursPerWeek), 1, MAX_HOURS_PER_WEEK)) problems.push(`Часов в неделю — целое от 1 до ${MAX_HOURS_PER_WEEK}.`);
  if (rate !== null && !inRange(rate, 0, 100_000_000)) problems.push('Ставка — целое число рублей или пусто.');
  if (budget !== null && !inRange(budget, 0, 100_000_000)) problems.push('Бюджет — целое число рублей или пусто.');
  if (!inRange(whole(draft.weeklyLlmLimit), 0, MAX_WEEKLY_LLM_LIMIT)) problems.push(`Запросов в неделю — от 0 до ${MAX_WEEKLY_LLM_LIMIT}.`);
  if (!inRange(whole(draft.digestHour), 0, 23)) problems.push('Час подборки — от 0 до 23.');
  if (!inRange(whole(draft.ideasPerRun), 3, 5)) problems.push('Идей за раз — от 3 до 5.');
  if (!inRange(whole(draft.digestSize), 1, MAX_DIGEST_SIZE)) problems.push(`В подборке — от 1 до ${MAX_DIGEST_SIZE}.`);

  return problems;
}

// Only what differs from the saved settings goes to the server.
export function changesOf(saved: IncomeSettings, draft: SettingsDraft): IncomeSettingsPatch {
  const next: IncomeSettingsPatch = {
    enabled: draft.enabled,
    hoursPerWeek: whole(draft.hoursPerWeek),
    minHourlyRate: optional(draft.minHourlyRate),
    minProjectBudget: optional(draft.minProjectBudget),
    remote: draft.remote,
    models: draft.models as IncomeSettingsPatch['models'],
    weeklyLlmLimit: whole(draft.weeklyLlmLimit),
    digestHour: whole(draft.digestHour),
    digestSize: whole(draft.digestSize),
    ideasWeekday: whole(draft.ideasWeekday),
    ideasPerRun: whole(draft.ideasPerRun),
  };
  const changes: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(next)) {
    const before = (saved as unknown as Record<string, unknown>)[key];

    if (JSON.stringify(before) !== JSON.stringify(value)) changes[key] = value;
  }

  return changes as IncomeSettingsPatch;
}

export function moveModel(models: string[], index: number, by: -1 | 1): string[] {
  const target = index + by;

  if (target < 0 || target >= models.length) return models;

  const next = [...models];

  [next[index], next[target]] = [next[target], next[index]];

  return next;
}
