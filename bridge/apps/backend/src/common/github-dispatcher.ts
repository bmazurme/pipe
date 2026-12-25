import { Logger } from '@nestjs/common';
import { ProxyAgent, type Dispatcher } from 'undici';

import { preferTunnel } from './tunnel-proxy';

// api.github.com is slow or unreachable from the production host at times (every request then ends in "The operation was aborted due to
// timeout": Improve runs, CI checks of pull requests, Lab). When GITHUB_PROXY_URL is set, the calls to GitHub go through that HTTP proxy —
// the stack's own vpn-client (http://vpn-client:1080), which Telegram already uses. Unset (the default) = direct, as before.
//
// Which proxy applies: what the owner chose in the Dashboard (kept in the database, set here by the settings service — on or off), and,
// while nothing was chosen, the GITHUB_PROXY_URL of the environment. Built once per URL — a ProxyAgent keeps its own connection pool.
let chosen: { enabled: boolean; url: string } | null = null;
let cached: { url: string; agent: ProxyAgent } | null = null;

// `null` = nothing chosen in the interface: the environment decides, as it did before the setting existed.
export function setGithubProxyChoice(
  choice: { enabled: boolean; url: string } | null,
): void {
  chosen = choice;
}

export function githubProxyUrl(): string | undefined {
  // Through the bridge's own tunnel (the VPN page's active connection) while it works, when the proxy is just the stack's static client.
  if (chosen) {
    return chosen.enabled && chosen.url ? preferTunnel(chosen.url) : undefined;
  }

  return preferTunnel(process.env.GITHUB_PROXY_URL?.trim() || undefined);
}

export function githubDispatcher(): Dispatcher | undefined {
  const url = githubProxyUrl();

  if (!url) return undefined;

  if (cached?.url !== url) cached = { url, agent: new ProxyAgent(url) };

  return cached.agent;
}

// A proxy that cannot even be reached — its name does not resolve (the stack's `vpn-client` does not exist on the cloud VM; the bridge's own tunnel
// is adopted only about a minute after a start), it refuses the connection, the network is unreachable. These errors happen BEFORE a byte of the
// request was sent, so trying again by another way is safe even for a POST. A timeout or a reset is not in the list: the request may have gone out.
const PROXY_UNREACHABLE = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

export function isProxyUnreachable(error: unknown): boolean {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;

  return typeof code === 'string' && PROXY_UNREACHABLE.has(code);
}

const logger = new Logger('GithubFetch');
let lastWarnAt = 0;

/**
 * fetch for api.github.com: through the configured proxy / the bridge's tunnel, and — the pool, not a single way — DIRECT when that proxy cannot be
 * reached at all. Without it, a backend that has just started (the tunnel is adopted a minute later) or a host with no `vpn-client` answered every
 * Improve page load with a 500 although GitHub itself was fine (2026-12-25). Said in the log at most once a minute.
 */
export async function fetchGithub(
  url: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const dispatcher = githubDispatcher();

  try {
    return await fetchImpl(url, { ...init, dispatcher } as RequestInit);
  } catch (error) {
    if (!dispatcher || !isProxyUnreachable(error)) throw error;

    if (Date.now() - lastWarnAt > 60_000) {
      lastWarnAt = Date.now();
      logger.warn(
        `The GitHub proxy cannot be reached (${(error as { cause?: { code?: string } }).cause?.code}) — going direct`,
      );
    }

    return fetchImpl(url, { ...init, dispatcher: undefined } as RequestInit);
  }
}
