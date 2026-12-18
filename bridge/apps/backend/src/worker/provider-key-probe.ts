// A stored API key can be revoked, run out of money or hit its limit without anyone noticing — and the pool audit used to count every such key as a
// working member. So once a day a worker (the one with the VPN, because bridge itself cannot reach most providers) makes the smallest possible request
// with each key and reports what the provider said. This is the pure part: which keys are due, and what a result means for the pool.

export const KEY_PROBE_STATUSES = [
  'ok',
  // The provider does not accept the key (401/403): revoked, wrong, or the account is blocked.
  'auth',
  // The key is accepted, but there is no money / quota left (402, or 429 «insufficient_quota»).
  'quota',
  // The provider answered with something else (a wrong model name, a 5xx): worth reading, not proof the key is dead.
  'error',
  // Nothing came back (no route, a timeout, a refused connection): says nothing about the key itself.
  'unreachable',
] as const;
export type KeyProbeStatus = (typeof KEY_PROBE_STATUSES)[number];

// A key is probed about once a day; the hour of slack stops a worker that polls a few minutes late from skipping a day.
export const PROBE_EVERY_MS = 23 * 3_600_000;
// A key handed to a worker is not handed to another one until this has passed (the first one is probably still at it, or has died).
export const PROBE_CLAIM_MS = 15 * 60_000;
// How many keys go out with one settings fetch: a probe is a handful of requests, never a burst.
export const PROBE_BATCH = 3;

export interface ProbeState {
  probedAt: Date | null;
  probeClaimedAt: Date | null;
}

export function probeDue(state: ProbeState, now: Date): boolean {
  if (
    state.probeClaimedAt !== null &&
    now.getTime() - state.probeClaimedAt.getTime() < PROBE_CLAIM_MS
  ) {
    return false;
  }

  return (
    state.probedAt === null ||
    now.getTime() - state.probedAt.getTime() >= PROBE_EVERY_MS
  );
}

// Only a key the provider itself refuses stops counting as a pool member. «Unreachable» and «error» are shown but never take a member away: a worker
// without a tunnel must not empty the pool.
export function probeUsable(status: string | null | undefined): boolean {
  return status !== 'auth' && status !== 'quota';
}

const NOTES: Partial<Record<KeyProbeStatus, string>> = {
  auth: 'провайдер не принимает ключ',
  quota: 'на ключе закончились деньги или лимит',
  error: 'провайдер ответил ошибкой',
  unreachable: 'провайдер не отвечает с воркера',
};

export function probeNote(
  status: string | null | undefined,
  detail: string | null | undefined,
): string | undefined {
  const base = NOTES[status as KeyProbeStatus];

  if (!base) return undefined;

  return detail ? `${base} (${detail})` : base;
}

export function isKeyProbeStatus(value: unknown): value is KeyProbeStatus {
  return (KEY_PROBE_STATUSES as readonly string[]).includes(value as string);
}
