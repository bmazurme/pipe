import { ChatModel } from '../chat/entities/chat.entity';

// Defaults of the Income module (INCOME-PLAN.md, the owner's answers of 2026-12-27). The models are a pool tried in order — the same pool as Habr and
// Vector; every usable one stays in it (CLAUDE.md, requirement 1), `gpt` last.
export const INCOME_SETTINGS_ID = 1;
export const DEFAULT_MODELS = ['haiku', 'deepseek', 'qwen', 'gpt'];
export const MODEL_CHOICES: string[] = Object.values(ChatModel).filter(
  (model) => model !== ChatModel.Custom,
);
export const DEFAULT_HOURS_PER_WEEK = 10;
export const MAX_HOURS_PER_WEEK = 80;
export const DEFAULT_WEEKLY_LLM_LIMIT = 300;
export const MAX_WEEKLY_LLM_LIMIT = 10_000;
export const DEFAULT_DIGEST_HOUR = 10;
export const DEFAULT_DIGEST_SIZE = 5;
export const MAX_DIGEST_SIZE = 20;
// 1 = Monday … 7 = Sunday.
export const DEFAULT_IDEAS_WEEKDAY = 1;
export const DEFAULT_IDEAS_PER_RUN = 4;
export const MIN_IDEAS_PER_RUN = 3;
export const MAX_IDEAS_PER_RUN = 5;
export const MAX_IDEA_NOTE_LENGTH = 1_000;
export const DEFAULT_TIMEZONE = 'Europe/Moscow';
// The owner named github.com/bmazurme as where his profile starts (2026-12-27).
export const DEFAULT_GITHUB_LOGINS = ['bmazurme'];
export const MAX_GITHUB_LOGINS = 5;
export const MAX_PROFILE_TEXT_LENGTH = 5_000;
export const MAX_ASSETS = 200;
export const REMOTE_MODES = ['preferred', 'required', 'any'] as const;
export type RemoteMode = (typeof REMOTE_MODES)[number];

export const MAX_NOTE_LENGTH = 2_000;
export const MAX_NOTES = 200;
export const MAX_DICTIONARY_ENTRIES = 500;
export const MIN_TERM_LENGTH = 2;
export const MAX_TERM_LENGTH = 255;
// A placeholder is one «word» (letters, digits, `_`, `-`), so it survives a model's answer and is found again on the way back.
export const PLACEHOLDER_PATTERN = /^[\p{L}\p{N}_-]{2,64}$/u;
export const MAX_CHECK_TEXT_LENGTH = 50_000;
