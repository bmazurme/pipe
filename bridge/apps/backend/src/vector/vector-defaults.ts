// Defaults of the Vector module's settings. The models are a pool tried in order: the next one when one does not answer — the same pool as the
// Habr digest's rating. Every usable provider stays in it (CLAUDE.md, requirement 1: a pool always keeps a choice): `gpt` (Codex, the owner's
// ChatGPT plan) is last, so it is reached only when the three before it do not answer. A member is not dropped to save limits — it is put last.
export const VECTOR_SETTINGS_ID = 1;
export const DEFAULT_MODELS = ['haiku', 'deepseek', 'qwen', 'gpt'];
export const MODEL_CHOICES = [
  'haiku',
  'sonnet',
  'opus',
  'gpt',
  'deepseek',
  'qwen',
  'codex',
];
export const DEFAULT_QUESTIONS_PER_DAY = 2;
export const MAX_QUESTIONS_PER_DAY = 5;
export const DEFAULT_QUESTION_FROM_HOUR = 10;
export const DEFAULT_QUESTION_TO_HOUR = 20;
export const DEFAULT_TIMEZONE = 'Europe/Moscow';
// The owner's GitHub account for the profile and for the repositories Vector creates (set in /vector_github; this is only where a fresh install starts).
export const DEFAULT_GITHUB_LOGINS = ['ntlstl'];
// The name of the owner's secret (Secrets page) that holds that account's GitHub token.
export const GITHUB_TOKEN_SECRET = 'VECTOR_GITHUB_TOKEN';
// A second token of the same account (a pool of keys, not one): used when the first is refused, expired or rate-limited.
export const GITHUB_TOKEN_SECRET_2 = 'VECTOR_GITHUB_TOKEN_2';
// The sprint's size, as the Telegram command and the page both accept it.
export const MIN_SPRINT_ITEMS = 2;
export const MAX_SPRINT_ITEMS = 6;
// How sure the profile is of a level the owner set by hand: their word, not a measurement, so high but not 1.
export const MANUAL_CONFIDENCE = 0.8;
