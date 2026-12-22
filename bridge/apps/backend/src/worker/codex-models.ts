// «gpt» is the ChatGPT-plan model: it runs through the Codex CLI on a leased sign-in (auth.json), never through an OpenAI API key — the plan's
// own 5-hour and weekly limits are what it spends. «codex» is the same thing under its older name, kept so existing jobs, chats and schedules
// keep working. One place that says so, for the queue SQL, the credential lease and the checks made when work is created.
export const CODEX_MODELS = ['codex', 'gpt'] as const;

export function runsOnCodex(model: string | null | undefined): boolean {
  return model === 'codex' || model === 'gpt';
}

// For queue SQL: «model::text NOT IN (…)» / «<> ANY» over the same list.
export const CODEX_MODELS_SQL = CODEX_MODELS.map((m) => `'${m}'`).join(', ');
