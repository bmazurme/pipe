import { ProxyAgent } from 'undici';

import { tunnelProxyUrl } from '../../common/tunnel-proxy';

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 5_000_000;

export type PageFetcher = (url: string) => Promise<string>;

let agent: { url: string; proxy: ProxyAgent } | null = null;

function viaTunnel(): ProxyAgent | null {
  const url = tunnelProxyUrl();

  if (!url) return null;
  if (agent?.url !== url) agent = { url, proxy: new ProxyAgent(url) };

  return agent.proxy;
}

async function once(url: string, dispatcher?: ProxyAgent): Promise<string> {
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'ntlstl-bridge-income (personal grant watch)',
      Accept: 'text/html,application/xhtml+xml,application/atom+xml,*/*',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...(dispatcher ? { dispatcher } : {}),
  } as RequestInit);

  if (!response.ok) throw new Error(`ответил ${response.status}`);

  const text = await response.text();

  return text.length > MAX_BYTES ? text.slice(0, MAX_BYTES) : text;
}

// A public page, by a pool of two ways: DIRECT first, and when that fails (a network error, a timeout, a 5xx — a GET is safe to repeat) the bridge's
// own tunnel, when it has one. The error says both, so a source that cannot be read names why.
export const fetchPage: PageFetcher = async (url) => {
  try {
    return await once(url);
  } catch (direct) {
    const tunnel = viaTunnel();
    const reason = direct instanceof Error ? direct.message : String(direct);

    if (!tunnel) throw new Error(`напрямую: ${reason}`);

    try {
      return await once(url, tunnel);
    } catch (proxied) {
      throw new Error(
        `напрямую: ${reason}; через туннель: ${proxied instanceof Error ? proxied.message : String(proxied)}`,
      );
    }
  }
};
