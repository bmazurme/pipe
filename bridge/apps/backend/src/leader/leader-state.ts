// R8 — who may act. One process-wide switch, because the things that must stop when this site is no longer the leader (the scheduled jobs, the Telegram
// long poll, every request that changes something) are spread over thirty classes and a decorator cannot be handed a service.
// Default: allowed. It turns off only when LeaderService has seen that another site holds a higher epoch AND LEADER_ENFORCE is on.

export interface LeaderTxt {
  epoch: number;
  site: string;
}

export interface OwnTerm {
  epoch: number;
  site: string;
}

// `epoch=7;site=pi;ts=2026-12-02T10:00:00Z` — the record promote writes next to the A records. Anything else is «no verdict», never «fence».
export function parseLeaderTxt(text: string): LeaderTxt | null {
  const fields = new Map<string, string>();

  for (const part of text.split(';')) {
    const [key, ...rest] = part.split('=');

    if (key && rest.length > 0) fields.set(key.trim(), rest.join('=').trim());
  }

  const epoch = Number(fields.get('epoch'));
  const site = fields.get('site');

  if (
    !Number.isInteger(epoch) ||
    epoch < 0 ||
    !site ||
    !/^[a-z0-9_-]{1,16}$/i.test(site)
  ) {
    return null;
  }

  return { epoch, site };
}

// The whole of §5.3: another site holds a HIGHER epoch than ours → we were replaced and must stop. Same or lower epoch, or the same site, → carry on.
export function mustStep(own: OwnTerm, record: LeaderTxt | null): boolean {
  return (
    record !== null && record.epoch > own.epoch && record.site !== own.site
  );
}

class LeaderGate {
  private fenced = false;

  allowed(): boolean {
    return !this.fenced;
  }

  setFenced(value: boolean): void {
    this.fenced = value;
  }
}

export const leaderGate = new LeaderGate();
