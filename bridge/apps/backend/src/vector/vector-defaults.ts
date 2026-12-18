// Defaults of the Vector module's settings. The models are the pool of the Habr digest's rating: the same workers, in the same order.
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
