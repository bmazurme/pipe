import type { UpdateProgressType, UpdateStatusType } from '@reports/shared';

// How long after it ended an update's outcome is still worth a banner — an old failure must not nag a week later.
const OUTCOME_FRESH_MS = 15 * 60 * 1000;
const ACTIVE = ['downloading', 'staged', 'applying', 'installing', 'building', 'rolling-back'];

export type BannerState =
  | { kind: 'none' }
  | { kind: 'available'; canUpdate: boolean; blockedReason: string | null }
  | { kind: 'running'; message: string; startedAt: string; action?: 'rollback' }
  | { kind: 'done'; message: string }
  | { kind: 'rolled-back-previous'; message: string }
  | { kind: 'failed'; message: string; rolledBack: boolean }
  | { kind: 'check-failed'; message: string };

// What the banner shows, from what the server says about the versions and about the update. The update's own progress wins
// over "a new version is available" while it runs, and its outcome is shown only while it is fresh and still relevant.
export function bannerState(status: UpdateStatusType | undefined, progress: UpdateProgressType | null | undefined, now: number, queryError?: string | null): BannerState {
  const age = progress ? now - new Date(progress.updatedAt).getTime() : Infinity;

  if (progress && ACTIVE.includes(progress.phase) && age < OUTCOME_FRESH_MS) return { kind: 'running', message: progress.message, startedAt: progress.startedAt, action: progress.action };

  // The owner asked to go back to the previous version: the outcome is not «the update failed», and it must show whether or not a newer release is on offer.
  if (progress?.action === 'rollback' && age < OUTCOME_FRESH_MS) {
    if (progress.phase === 'rolled-back') return { kind: 'rolled-back-previous', message: progress.message };
    if (progress.phase === 'failed') return { kind: 'failed', message: progress.message, rolledBack: false };
  }

  // Applied: the build running now is the one the update brought.
  if (progress?.phase === 'done' && age < OUTCOME_FRESH_MS && status?.current?.releaseId === progress.releaseId) {
    return { kind: 'done', message: progress.message };
  }

  // The check itself did not work (bad bridge settings, bridge down, the status request failed) — not the same as "up to date".
  if (!status?.updateAvailable) {
    const checkError = status?.error ?? queryError;

    return checkError ? { kind: 'check-failed', message: checkError } : { kind: 'none' };
  }

  if (!status.latest) return { kind: 'none' };

  if ((progress?.phase === 'failed' || progress?.phase === 'rolled-back') && age < OUTCOME_FRESH_MS) {
    return { kind: 'failed', message: progress.message, rolledBack: progress.phase === 'rolled-back' };
  }

  return { kind: 'available', canUpdate: status.selfUpdate?.available ?? true, blockedReason: status.selfUpdate?.reason ?? null };
}
