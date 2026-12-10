import { isDeadSignIn, parseCodexAuth } from './codex-auth';

const jwt = (claims: object) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const auth = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    OPENAI_API_KEY: null,
    tokens: {
      id_token: jwt({
        email: 'me@example.com',
        'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' },
      }),
      access_token: 'a',
      refresh_token: 'r',
      account_id: 'acc',
    },
    last_refresh: '2026-12-10T00:00:00Z',
    ...over,
  });

describe('parseCodexAuth', () => {
  it('accepts a ChatGPT sign-in and reads the e-mail and plan for the listing', () => {
    const parsed = parseCodexAuth(auth());

    expect(parsed).toMatchObject({
      ok: true,
      summary: { email: 'me@example.com', plan: 'plus' },
    });
  });

  it('accepts one whose id_token cannot be read, just without the summary', () => {
    const parsed = parseCodexAuth(
      auth({
        tokens: { id_token: 'garbage', access_token: 'a', refresh_token: 'r' },
      }),
    );

    expect(parsed).toMatchObject({
      ok: true,
      summary: { email: null, plan: null },
    });
  });

  it.each([
    ['not JSON', 'nope', 'это не JSON'],
    ['an array', '[]', 'ожидался объект'],
    [
      'an API-key login',
      JSON.stringify({ OPENAI_API_KEY: 'sk-x', tokens: null }),
      'Sign in with ChatGPT',
    ],
    [
      'no refresh token',
      JSON.stringify({ tokens: { access_token: 'a', refresh_token: '' } }),
      'refresh_token',
    ],
    ['too big', 'x'.repeat(64 * 1024 + 1), 'слишком большой'],
  ])('refuses %s, saying why', (_what, text, reason) => {
    const parsed = parseCodexAuth(text);

    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? '' : parsed.reason).toContain(reason);
  });
});

describe('isDeadSignIn', () => {
  it.each([
    'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.',
    'Your access token could not be refreshed because your refresh token has expired.',
    'refresh token was revoked',
    'invalid_grant',
  ])('a dead sign-in: %s', (text) => expect(isDeadSignIn(text)).toBe(true));

  it.each([
    'rate limit reached',
    'stream disconnected before completion',
    'timeout',
  ])('not a dead sign-in: %s', (text) =>
    expect(isDeadSignIn(text)).toBe(false),
  );
});
