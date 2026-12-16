// The one rule for "is this worker online". Every place that shows or reasons about a worker being up — the Worker page, the Inbox,
// the chat's system facts — asks this, so they cannot disagree.
//
// How stale a heartbeat can be before the worker is considered "down" —
// generous relative to worker's own default poll interval (POLL_INTERVAL_SEC
// in worker/src/config.ts, default 10s) to absorb one slow or dropped poll
// without flapping between up/down on every page refresh.
export const STALE_AFTER_MS = 30_000;

export function isWorkerOnline(
  lastSeenAt: Date | null,
  now: number = Date.now(),
): boolean {
  return lastSeenAt !== null && now - lastSeenAt.getTime() < STALE_AFTER_MS;
}
