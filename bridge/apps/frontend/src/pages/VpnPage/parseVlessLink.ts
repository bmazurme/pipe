// A vless:// link has no panel URL/API token (those are admin-only, never
// part of a client link) — it only ever autofills the server address, and
// the name when the link carries a remark and nothing's been typed yet.
export function parseVlessLink(raw: string): { serverAddress: string; name: string | null } | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }

  if (url.protocol !== 'vless:' || !url.hostname) return null;

  return {
    serverAddress: url.hostname,
    name: url.hash ? decodeURIComponent(url.hash.slice(1)) || null : null,
  };
}

// A subscription link is an https:// address a provider gives out; bridge fetches it and runs with the first vless:// link on it.
// A single vless:// link is accepted in its place (bridge takes it as a subscription of one link — for a relay of our own, which has
// no page to serve). The name after the # (Hiddify: …#PaperVPN) is the provider's name for the profile.
export function parseSubscriptionLink(raw: string): { host: string; name: string | null } | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }

  if ((url.protocol !== 'https:' && url.protocol !== 'vless:') || !url.hostname) return null;

  let name: string | null = null;
  try {
    name = decodeURIComponent(url.hash.slice(1)).trim() || null;
  } catch {
    name = null;
  }

  return { host: url.hostname, name };
}
