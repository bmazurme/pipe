// Shared plumbing for every call worker makes to bridge. A request without an
// AbortSignal can hang the whole poll loop (index.ts calls claim every tick), so
// the timeout lives here once instead of in each client.
// Transfers get a longer budget since a parcel/result can be a real file.
export const API_TIMEOUT_MS = 15_000;
export const TRANSFER_TIMEOUT_MS = 120_000;

// A non-ok answer from bridge. The status is kept so a caller can tell "my key was revoked" (401) from "bridge is
// down" (5xx) without parsing the message.
export class BridgeHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'BridgeHttpError';
  }
}

export function bearer(apiKey: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

export interface BridgeFetchOptions {
  timeoutMs?: number;
  // When set, a non-ok response throws `<expectOk> failed (<status>)`, with the
  // response body appended if `includeBody` is true. Leave unset to inspect the
  // response yourself.
  expectOk?: string;
  includeBody?: boolean;
}

export async function bridgeFetch(
  url: string,
  init: RequestInit = {},
  { timeoutMs = API_TIMEOUT_MS, expectOk, includeBody = false }: BridgeFetchOptions = {},
): Promise<Response> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });

  if (expectOk !== undefined && !response.ok) {
    const body = includeBody ? `: ${await response.text()}` : '';
    throw new BridgeHttpError(`${expectOk} failed (${response.status})${body}`, response.status);
  }

  return response;
}

// Bridge answers "nothing to claim" with an empty body (204 now; an older
// deployment may still send 201 with no body), never a 200 with JSON "null".
// response.json() throws on an empty body, so check the raw text first rather
// than assuming a specific status code.
export async function readOptionalJson<T>(response: Response): Promise<T | null> {
  const text = await response.text();
  return text ? (JSON.parse(text) as T | null) : null;
}

// Tells bridge what a Claude run reported — plan limits and, for a job, tokens and cost. Best-effort: an
// old bridge without the route, a timeout, anything — a run's outcome never depends on this.
export async function reportClaudeUsage(
  apiUrl: string,
  apiKey: string,
  report: { limits?: unknown; usage?: unknown; probe?: boolean },
  jobId?: number,
): Promise<void> {
  if (!report.limits && !report.usage) return;

  try {
    await bridgeFetch(
      `${apiUrl}/api/v1/worker/jobs/usage`,
      { method: 'POST', headers: bearer(apiKey, true), body: JSON.stringify({ ...(jobId !== undefined ? { jobId } : {}), ...report }) },
      { expectOk: 'Reporting Claude usage' },
    );
  } catch {
    // Deliberately ignored — see above.
  }
}

// Hands a leased Codex sign-in back to bridge when a run ends (see modelRunners/codexRunner.ts). Never throws: a release that does not arrive only
// keeps the sign-in busy until its lease lapses. Retried once — a lost release costs hours of a busy sign-in.
export async function releaseCodexLease(
  apiUrl: string,
  apiKey: string,
  lease: { credentialId: number; leaseToken: string },
  handBack: { authJson: string | null; failure: string | null },
): Promise<void> {
  const body = JSON.stringify({
    leaseToken: lease.leaseToken,
    ...(handBack.authJson ? { authJson: handBack.authJson } : {}),
    ...(handBack.failure ? { failure: handBack.failure.slice(0, 2000) } : {}),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await bridgeFetch(
        `${apiUrl}/api/v1/worker/codex-credentials/${lease.credentialId}/release`,
        { method: 'POST', headers: bearer(apiKey, true), body },
        { expectOk: 'Releasing the Codex sign-in' },
      );
      return;
    } catch {
      // Tried again once, then left to lapse.
    }
  }
}
