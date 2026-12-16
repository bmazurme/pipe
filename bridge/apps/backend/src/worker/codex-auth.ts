// What bridge checks in an uploaded Codex sign-in (the auth.json of `codex login`), and what it shows of it. Nothing here is trusted for access: the
// token is only ever handed to a worker, which hands it to the Codex CLI.

export const MAX_AUTH_JSON_CHARS = 64 * 1024;

export interface CodexAuthSummary {
  email: string | null;
  plan: string | null;
}

function jwtClaims(token: unknown): Record<string, unknown> | null {
  if (typeof token !== 'string') return null;

  const part = token.split('.')[1];

  if (!part) return null;

  try {
    return JSON.parse(
      Buffer.from(
        part.replace(/-/g, '+').replace(/_/g, '/'),
        'base64',
      ).toString('utf8'),
    ) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The parsed file, or the reason it is not a ChatGPT sign-in of the Codex CLI. */
export function parseCodexAuth(
  text: string,
):
  | { ok: true; json: Record<string, unknown>; summary: CodexAuthSummary }
  | { ok: false; reason: string } {
  if (text.length > MAX_AUTH_JSON_CHARS) {
    return { ok: false, reason: 'файл слишком большой для auth.json' };
  }

  let json: unknown;

  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'это не JSON — нужен файл ~/.codex/auth.json' };
  }

  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { ok: false, reason: 'ожидался объект auth.json' };
  }

  const tokens = (json as Record<string, unknown>).tokens as
    Record<string, unknown> | undefined;

  if (
    !tokens ||
    typeof tokens.refresh_token !== 'string' ||
    tokens.refresh_token.length === 0 ||
    typeof tokens.access_token !== 'string'
  ) {
    return {
      ok: false,
      reason:
        'в файле нет входа через ChatGPT (tokens.refresh_token) — войдите командой codex login и выберите «Sign in with ChatGPT»',
    };
  }

  const claims = jwtClaims(tokens.id_token) ?? {};
  const auth = (claims['https://api.openai.com/auth'] ?? {}) as Record<
    string,
    unknown
  >;
  const email = typeof claims.email === 'string' ? claims.email : null;
  const plan =
    typeof auth.chatgpt_plan_type === 'string' ? auth.chatgpt_plan_type : null;

  return {
    ok: true,
    json: json as Record<string, unknown>,
    summary: {
      email: email ? email.slice(0, 255) : null,
      plan: plan ? plan.slice(0, 32) : null,
    },
  };
}

/** The messages of the Codex CLI that mean the sign-in itself is dead (not a passing network or rate-limit failure). */
export function isDeadSignIn(reason: string): boolean {
  return /refresh token (has expired|was already used|was revoked)|could not be refreshed|log out and sign in again|token_expired|invalid_grant/i.test(
    reason,
  );
}
