// Updating the boards' scripts by itself. The button («Обновить» on the page «Платы», or the one in Telegram) makes a decision the board's agent
// carries out: install the outdated scripts from `main`, each after `bash -n`, with the old ones kept and put back on any failure. This decides, when the
// owner has switched it on, WHEN bridge makes that decision instead of the owner: only in the same window as the worker auto-update (the night), one
// board at a time, and never again for a commit that already failed (or was cancelled) on that board. Pure; ScriptsAutoUpdateService supplies the
// facts and does the asking.

// After a decision (applied, failed) nothing else is started for this long: the next board waits for the first to prove itself. A scripts
// decision takes the agent a minute and the board reports right after it, so this is shorter than the worker one.
export const SCRIPTS_SETTLE_MS = 10 * 60_000;

export interface ScriptsFacts {
  host: string;
  reportedAt: Date;
  /** The commit of `main` the board's report compared with. */
  mainSha: string;
  /** Outdated scripts bridge may name to this board (the agent version is taken into account). */
  updatable: number;
  /** Whether a scripts decision for this board is waiting for the agent. */
  pending: boolean;
  /** The newest scripts decision of this board, if any. */
  last: {
    status: string;
    finishedAt: Date | null;
    sha: string;
  } | null;
  /** Is the board's last report fresh enough to act on. */
  fresh: boolean;
}

export type ScriptsVerdict = { update: true } | { update: false; why: string };

// Whether to update THIS board now. `anyOtherBusy`: another board has a scripts decision waiting, or finished one less than SCRIPTS_SETTLE_MS ago.
export function decideScripts(
  board: ScriptsFacts,
  ctx: { now: Date; anyOtherBusy: boolean },
): ScriptsVerdict {
  if (board.updatable === 0) return { update: false, why: 'up to date' };
  if (!board.fresh)
    return { update: false, why: 'the board has not reported lately' };
  if (board.pending)
    return { update: false, why: 'a decision is already waiting' };
  if (ctx.anyOtherBusy)
    return {
      update: false,
      why: 'another board is being updated or has just been',
    };

  const last = board.last;

  if (last?.finishedAt) {
    // The report must be NEWER than the last decision: an hourly report that predates it still says «outdated».
    if (board.reportedAt.getTime() <= last.finishedAt.getTime()) {
      return { update: false, why: 'the report is older than the last update' };
    }

    if (ctx.now.getTime() - last.finishedAt.getTime() < SCRIPTS_SETTLE_MS) {
      return { update: false, why: 'the last update was just now' };
    }
  }

  // The same commit was already tried here: a failed one is not repeated by itself, a cancelled one is the owner's «no», and an applied one that left
  // something outdated does not converge by being applied again. A newer commit of `main` (or the owner's button) starts afresh.
  if (
    last &&
    last.sha === board.mainSha &&
    ['failed', 'cancelled', 'applied'].includes(last.status)
  ) {
    return { update: false, why: `this commit already ${last.status} here` };
  }

  return { update: true };
}
