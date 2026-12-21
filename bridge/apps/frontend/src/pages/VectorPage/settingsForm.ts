import type { VectorOverview, VectorSettingsPatch } from '../../store/api';

// The settings form: what the owner edits is held as text (so a half-typed number is not lost), checked here the same way the server checks it, and only
// what actually changed is sent. Pure, so it can be tested without the page.

export const MODEL_CHOICES = ['haiku', 'sonnet', 'opus', 'gpt', 'deepseek', 'qwen', 'codex'] as const;
export const MAX_QUESTIONS_PER_DAY = 5;
export const MIN_SPRINT_ITEMS = 2;
export const MAX_SPRINT_ITEMS = 6;

type Settings = VectorOverview['settings'];

export interface SettingsDraft {
  enabled: boolean;
  models: string[];
  llmEnabled: boolean;
  answersToModel: boolean;
  questionsPerDay: string;
  questionFromHour: string;
  questionToHour: string;
  sprintEnabled: boolean;
  sprintWeekday: number;
  sprintHour: string;
  sprintItems: string;
  timezone: string;
}

export function draftOf(settings: Settings): SettingsDraft {
  return {
    enabled: settings.enabled,
    models: [...settings.models],
    llmEnabled: settings.llmEnabled,
    answersToModel: settings.answersToModel,
    questionsPerDay: String(settings.questionsPerDay),
    questionFromHour: String(settings.questionFromHour),
    questionToHour: String(settings.questionToHour),
    sprintEnabled: settings.sprintEnabled,
    sprintWeekday: settings.sprintWeekday,
    sprintHour: String(settings.sprintHour),
    sprintItems: String(settings.sprintItems),
    timezone: settings.timezone,
  };
}

function whole(text: string): number | null {
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
}

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zone });

    return true;
  } catch {
    return false;
  }
}

/** What is wrong with the draft, in words; nothing is sent while the list is not empty. */
export function problemsOf(draft: SettingsDraft): string[] {
  const problems: string[] = [];
  const range = (text: string, min: number, max: number, what: string): number | null => {
    const value = whole(text);

    if (value === null || value < min || value > max) {
      problems.push(`${what}: целое число от ${min} до ${max}.`);

      return null;
    }

    return value;
  };

  range(draft.questionsPerDay, 0, MAX_QUESTIONS_PER_DAY, 'Вопросов в день');

  const from = range(draft.questionFromHour, 0, 23, 'Вопросы с часа');
  const to = range(draft.questionToHour, 1, 24, 'Вопросы до часа');

  if (from !== null && to !== null && from >= to) problems.push('Окно вопросов: «с» должно быть раньше «до».');

  range(draft.sprintHour, 0, 21, 'Час спринта');
  range(draft.sprintItems, MIN_SPRINT_ITEMS, MAX_SPRINT_ITEMS, 'Пунктов в спринте');

  if (!validZone(draft.timezone.trim())) problems.push('Часовой пояс: нужен пояс IANA, например Europe/Moscow.');

  return problems;
}

/** Only the fields that differ from what is stored. */
export function changesOf(settings: Settings, draft: SettingsDraft): VectorSettingsPatch {
  const now = draftOf(settings);
  const patch: VectorSettingsPatch = {};

  if (draft.enabled !== now.enabled) patch.enabled = draft.enabled;
  if (draft.models.join(',') !== now.models.join(',')) patch.models = draft.models as VectorSettingsPatch['models'];
  if (draft.llmEnabled !== now.llmEnabled) patch.llmEnabled = draft.llmEnabled;
  if (draft.answersToModel !== now.answersToModel) patch.answersToModel = draft.answersToModel;
  if (draft.questionsPerDay.trim() !== now.questionsPerDay) patch.questionsPerDay = Number(draft.questionsPerDay);
  if (draft.questionFromHour.trim() !== now.questionFromHour) patch.questionFromHour = Number(draft.questionFromHour);
  if (draft.questionToHour.trim() !== now.questionToHour) patch.questionToHour = Number(draft.questionToHour);
  if (draft.sprintEnabled !== now.sprintEnabled) patch.sprintEnabled = draft.sprintEnabled;
  if (draft.sprintWeekday !== now.sprintWeekday) patch.sprintWeekday = draft.sprintWeekday;
  if (draft.sprintHour.trim() !== now.sprintHour) patch.sprintHour = Number(draft.sprintHour);
  if (draft.sprintItems.trim() !== now.sprintItems) patch.sprintItems = Number(draft.sprintItems);
  if (draft.timezone.trim() !== now.timezone) patch.timezone = draft.timezone.trim();

  return patch;
}

/** Moves a model one place up or down the pool (the first one is asked first). */
export function moveModel(models: string[], index: number, by: -1 | 1): string[] {
  const target = index + by;

  if (target < 0 || target >= models.length) return models;

  const next = [...models];

  [next[index], next[target]] = [next[target], next[index]];

  return next;
}
