import type { ReviewState, ReviewVerdict } from './review.js';
import type { Verification } from './verification.js';

// The order of the check, apart from how each step is run (jobRunner.ts supplies the steps), so that the order itself can be tested:
//
//   the main model has finished  →  the project's own check script (when there is one)  →  the reviewer looks
//     • the reviewer says «ok» and the script did not fail      → passed
//     • the reviewer wants changes, or the script failed        → the main model redoes the work with the remarks, then the script and the reviewer again,
//                                                                 at most `maxRounds` times; remarks still left after that → unresolved
//     • the reviewer could not be run or said nothing usable    → unavailable (nobody looked) — unless the script failed, which still sends the work back
//
// Redoing needs the same model to be run again: a run that cannot be repeated (Codex: its sign-in is leased to one run) gets a verdict only.

export interface ReviewLoopSteps {
  /** Rounds the main model may redo the work for (0 = a verdict only). */
  maxRounds: number;
  /** False when the main model's run cannot be repeated. */
  canRework: boolean;
  /** The project's own check on the files as they are now; null when there is none or it could not run. */
  verify: () => Promise<Verification | null>;
  /** One look by the reviewer; null = it could not be run or its answer had no verdict (the step has said why in the log). */
  review: (verification: Verification | null) => Promise<ReviewVerdict | null>;
  /** The main model again, with these remarks (and the script's output when it failed). Throws when that run fails. */
  rework: (remarks: string[], verification: Verification | null) => Promise<void>;
  log: (text: string) => void;
  aborted: () => boolean;
}

export interface ReviewOutcome {
  state: ReviewState;
  /** How many times the main model redid the work. */
  rounds: number;
  /** The reviewer's last verdict, null when there never was one. */
  last: ReviewVerdict | null;
  /** The project's own check on the final files. */
  verification: Verification | null;
}

export async function runReviewLoop(steps: ReviewLoopSteps, firstVerification: Verification | null): Promise<ReviewOutcome> {
  let verification = firstVerification;
  let rounds = 0;
  let last: ReviewVerdict | null = null;
  // A reviewer that could not be reached is not asked again in the same job (each try may take its whole time limit).
  let reviewerDown = false;

  for (;;) {
    steps.log(`Review: round ${rounds + 1}…\n`);

    const verdict = reviewerDown ? null : await steps.review(verification);

    if (verdict) last = verdict;
    else reviewerDown = true;

    const scriptFailed = verification?.status === 'failed';
    const wantsChanges = verdict?.verdict === 'changes' || scriptFailed;

    if (!wantsChanges) return { state: verdict ? 'passed' : 'unavailable', rounds, last, verification };

    const remarks = verdict?.verdict === 'changes' ? verdict.issues : [];

    if (!steps.canRework || rounds >= steps.maxRounds || steps.aborted()) {
      return { state: 'unresolved', rounds, last: verdict ?? last, verification };
    }

    rounds++;
    steps.log(`Review: ${remarks.length} remark${remarks.length === 1 ? '' : 's'}${scriptFailed ? ' and a failed project check' : ''} — the main model redoes the work (${rounds} of ${steps.maxRounds})\n`);
    await steps.rework(remarks, scriptFailed ? verification : null);
    verification = await steps.verify();
  }
}
