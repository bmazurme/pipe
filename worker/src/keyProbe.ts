import { bearer, bridgeFetch } from './bridgeHttp.js';
import { completionHeaders, routeFor } from './openAiRequest.js';
import { resolveOpenAiCompatibleConfig, type OpenAiCompatibleModel, type ProviderOverride } from './providers.js';
import { resolveDispatcher } from './proxyAgent.js';
import { RouteUnavailableError } from './routing.js';

export type KeyProbeStatus = 'ok' | 'auth' | 'quota' | 'error' | 'unreachable';

export interface KeyProbeResult {
  status: KeyProbeStatus;
  /** A few words, never a key or a response body. */
  note: string | null;
}

/** A stored provider key bridge asks this worker to try (see bridge's provider-key-probe.ts). */
export interface KeyProbeTarget {
  id: number;
  provider: string;
  apiKey: string;
  baseUrl: string | null;
  model: string | null;
  route: string;
  authScheme: string;
  extraHeaders: Record<string, string> | null;
  timeoutSec: number | null;
}

export interface ProbeLog {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
}

export type RequestFn = (url: string, init: { method: string; headers: Record<string, string>; body: string }, proxyUrl: string | undefined, timeoutMs: number) => Promise<{ status: number; text: string }>;

// The smallest request there is: one token out, a one-word prompt. It costs a fraction of a cent, and it is the only thing that tells a key with no money
// (402, or 429 «insufficient_quota») from a working one — a model list answers 200 for a key whose balance is zero.
const PROBE_TIMEOUT_MS = 30_000;
const MAX_PER_ROUND = 3;
const QUOTA_WORDS = /insufficient|quota|billing|balance|exceeded your current|payment|credit/i;

export const defaultRequest: RequestFn = async (url, init, proxyUrl, timeoutMs) => {
  const response = await fetch(url, {
    ...init,
    // `dispatcher` is a Node/undici-specific fetch extension, real at runtime and untyped here (as in the chat runner).
    dispatcher: resolveDispatcher(proxyUrl),
    signal: AbortSignal.timeout(timeoutMs),
  } as RequestInit);

  return { status: response.status, text: (await response.text()).slice(0, 2000) };
};

// A provider's own error code («invalid_api_key», «insufficient_quota») is useful in the note; the rest of the body is not kept.
function errorCode(text: string): string | null {
  try {
    const body = JSON.parse(text) as { error?: { code?: unknown; type?: unknown } | string };
    const raw = typeof body.error === 'object' && body.error ? (body.error.code ?? body.error.type) : null;

    return typeof raw === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function classifyAnswer(status: number, text: string): KeyProbeResult {
  const code = errorCode(text);
  const tag = code ? `${status} ${code}` : String(status);

  if (status >= 200 && status < 300) return { status: 'ok', note: null };
  if (status === 401 || status === 403) return { status: 'auth', note: tag };
  if (status === 402) return { status: 'quota', note: tag };

  if (status === 429) {
    // A plain rate limit proves the key works; «you exceeded your current quota» is a key that has run dry.
    return QUOTA_WORDS.test(text) ? { status: 'quota', note: tag } : { status: 'ok', note: 'rate limit (429) — the key itself works' };
  }

  if (status >= 500) return { status: 'unreachable', note: `server error ${status}` };

  // 400/404/422…: the server answered and did not refuse the key — typically a wrong model name.
  return { status: 'error', note: tag };
}

// One key, tried the way a job would use it (same address, same auth scheme, same route through the VPN). Never throws.
export async function probeKey(target: KeyProbeTarget, proxyUrl: string | undefined, request: RequestFn = defaultRequest): Promise<KeyProbeResult> {
  try {
    const override: ProviderOverride = {
      apiKey: target.apiKey,
      baseUrl: target.baseUrl,
      model: target.model,
      route: target.route as ProviderOverride['route'],
      authScheme: target.authScheme as ProviderOverride['authScheme'],
      extraHeaders: target.extraHeaders,
      timeoutSec: target.timeoutSec,
    };
    const config = resolveOpenAiCompatibleConfig(target.provider as OpenAiCompatibleModel, {}, override);
    const route = routeFor(config, proxyUrl);
    const answer = await request(
      `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: completionHeaders(config),
        body: JSON.stringify({ model: config.model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
      },
      route.proxyUrl,
      PROBE_TIMEOUT_MS,
    );

    return classifyAnswer(answer.status, answer.text);
  } catch (error) {
    if (error instanceof RouteUnavailableError) return { status: 'unreachable', note: 'нужен VPN, на этом воркере его нет' };

    const name = error instanceof Error ? error.name : '';

    return { status: 'unreachable', note: name === 'TimeoutError' || name === 'AbortError' ? 'таймаут' : 'нет ответа' };
  }
}

export interface KeyProbeOptions {
  apiUrl: string;
  log?: ProbeLog;
  request?: RequestFn;
  send?: (apiUrl: string, key: string, id: number, result: KeyProbeResult) => Promise<void>;
}

// Best-effort like the other reports: an old bridge without the route, a timeout, anything — the worker's work never depends on it.
export async function reportKeyProbe(apiUrl: string, key: string, id: number, result: KeyProbeResult): Promise<void> {
  try {
    await bridgeFetch(
      `${apiUrl}/api/v1/worker/key-probes/${id}`,
      { method: 'POST', headers: bearer(key, true), body: JSON.stringify(result) },
      { expectOk: 'Reporting a key probe' },
    );
  } catch {
    // Deliberately ignored — a result that does not arrive is asked for again when the key's claim lapses.
  }
}

// Runs on every settings fetch that carries keys to try (a few times a day at most), beside the polling — never waiting, never throwing, never two
// rounds at once.
export class KeyProbe {
  private running = false;

  constructor(private readonly options: KeyProbeOptions) {}

  consider(remote: { proxyUrl?: string | null; keyProbes?: KeyProbeTarget[] | null }, key: string): void {
    const targets = (remote.keyProbes ?? []).slice(0, MAX_PER_ROUND);

    if (this.running || targets.length === 0) return;

    this.running = true;

    void this.round(targets, remote.proxyUrl?.trim() || undefined, key).finally(() => {
      this.running = false;
    });
  }

  private async round(targets: KeyProbeTarget[], proxyUrl: string | undefined, key: string): Promise<void> {
    for (const target of targets) {
      try {
        const result = await probeKey(target, proxyUrl, this.options.request);

        this.options.log?.info({ keyId: target.id, provider: target.provider, status: result.status }, 'key probe');
        await (this.options.send ?? reportKeyProbe)(this.options.apiUrl, key, target.id, result);
      } catch (error) {
        this.options.log?.warn({ err: error }, 'key probe failed');
      }
    }
  }
}
