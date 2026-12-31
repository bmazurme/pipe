import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../base.entity';
import type { Routing } from '../../router/router-policy';
import type { Plan } from '../plan';

// What a run keeps of the worker's check verdict (A3): never the script output.
export interface StoredVerification {
  status: 'passed' | 'failed' | 'unverified';
  summary: string;
  notVerified: string[];
}

export enum ImproveRunStatus {
  // The run is recorded; the snapshot and the parcel are still being built in the background.
  Preparing = 'preparing',
  // The worker job exists and has not finished (queued/claimed vs running).
  Queued = 'queued',
  Running = 'running',
  // The job succeeded; bridge is committing the result to a branch and opening the PR.
  Publishing = 'publishing',
  PrOpen = 'pr_open',
  // The run finished but changed nothing worth a PR.
  NoChanges = 'no_changes',
  Failed = 'failed',
  Cancelled = 'cancelled',
  // An analysis run that finished: its proposals are in `result`, and (when asked) already filed as issues.
  Analyzed = 'analyzed',
  // A CI repair run that finished: its fix is a new commit on the existing PR's branch.
  PrUpdated = 'pr_updated',
  // A6: a cheap model is reading the task before the real run, to list what is unclear (a worker job of its own)…
  Clarifying = 'clarifying',
  // …and found something only the owner can decide: the run waits for the answers (page «Вопросы»), then starts by itself.
  AwaitingAnswer = 'awaiting_answer',
  // A13: a worker is writing the plan for a large task before it is done (a job of its own)…
  Planning = 'planning',
  // …and the plan waits for the owner's yes or no (Telegram, the Improve page); only a yes starts the work.
  AwaitingPlan = 'awaiting_plan',
}

export const ACTIVE_RUN_STATUSES = [
  ImproveRunStatus.Preparing,
  ImproveRunStatus.Queued,
  ImproveRunStatus.Running,
  ImproveRunStatus.Publishing,
  ImproveRunStatus.Clarifying,
  ImproveRunStatus.AwaitingAnswer,
  ImproveRunStatus.Planning,
  ImproveRunStatus.AwaitingPlan,
];

// 'ci' = started by bridge itself because CI went red on one of its pull requests.
// 'escalation' = A9: one more attempt on the model a step up, after a cheap one did not manage.
export type ImproveTrigger =
  'manual' | 'schedule' | 'ci' | 'chat' | 'conflict' | 'escalation';
// Why a run failed, when it is known to be the TASK (the model's work), not the plumbing: a stronger model might do better (A9). Null for every
// other failure — a publish that could not reach GitHub, a worker that went away.
// 'task-handled' once the A9 sweep has decided about it (escalated, or why not), so it is decided once.
export type ImproveFailureCause = 'task' | 'task-handled';
// 'repair' fixes a red CI on an open PR of an earlier 'issue' run.
export type ImproveRunKind = 'issue' | 'analysis' | 'repair';

// One attempt to implement one GitHub issue: snapshot → worker job → branch + PR.
@Entity({ name: 'improve_runs' })
@Index(['issueNumber', 'status'])
@Index('IDX_improve_runs_status', ['status'])
export class ImproveRun extends BaseEntity {
  @Column({ type: 'int', unsigned: true })
  userId: number;

  // 'issue' implements one GitHub issue; 'analysis' reads the repo and proposes some; 'repair' fixes a red CI on the PR of an earlier issue run.
  @Column({ type: 'varchar', length: 16, default: 'issue' })
  kind: ImproveRunKind;

  // Null for an analysis (it is not about one issue).
  @Column({ type: 'int', unsigned: true, nullable: true })
  issueNumber: number | null;

  @Column({ type: 'varchar', length: 255 })
  issueTitle: string;

  // What was asked for: a model, or 'auto' — and then the model the router chose (`routing` says why) once the run was prepared.
  @Column({ type: 'varchar', length: 16 })
  model: string;

  // Set for an 'auto' issue run once the router has chosen (router-policy.ts `Routing`): the model and the reason in words.
  @Column({ type: 'jsonb', nullable: true })
  routing: Routing | null;

  @Column({ type: 'varchar', length: 16, default: 'manual' })
  trigger: ImproveTrigger;

  @Column({ type: 'int', unsigned: true, nullable: true })
  scheduleId: number | null;

  @Column({ type: 'varchar', length: 24, default: ImproveRunStatus.Queued })
  status: ImproveRunStatus;

  @Column({ type: 'int', unsigned: true, nullable: true })
  jobId: number | null;

  // The commit the snapshot was taken from, and a path → sha256 of every file the
  // worker was given. The result is diffed against this, and the branch is cut from
  // exactly this commit.
  @Column({ type: 'varchar', length: 64, nullable: true })
  baseSha: string | null;

  // Not selected by default: it is large and only publish() reads it.
  @Column({ type: 'text', nullable: true, select: false })
  baseline: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  branch: string | null;

  @Column({ type: 'int', unsigned: true, nullable: true })
  prNumber: number | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  prUrl: string | null;

  // Analysis only: JSON of { categories, autoCreate, items: [{ category, title, risk,
  // body, issueNumber?, duplicateOf? }] }.
  @Column({ type: 'text', nullable: true })
  result: string | null;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  // CI watcher only: the head commit it last acted on and what it already did there (re-run, exhausted, conflict…), so a restart repeats nothing.
  @Column({ type: 'jsonb', nullable: true })
  ciHandled: { sha: string; actions: string[] } | null;

  // The saved Context the run was started with: kept so that a run that waited for answers still hands it to its worker (A6).
  @Column({ type: 'int', unsigned: true, nullable: true })
  contextId: number | null;

  // How many times the check before the pull request failed and the worker was sent back to fix it (A3, verification.ts).
  // A13: the plan of a large task — only the owner's answers (A6) while it is being written, the whole plan once it is, and what the approved work followed.
  @Column({ type: 'jsonb', nullable: true })
  plan: (Partial<Plan> & { clarifications: string }) | null;

  @Column({ type: 'smallint', default: 0 })
  gateRetries: number;

  // The worker's own check verdict of the latest attempt, for the Runs tab. Null for runs without one (older runs, repairs).
  @Column({ type: 'jsonb', nullable: true })
  verification: StoredVerification | null;

  // A9: set on a run that is the one more attempt after another run (a failed one, or the last CI repair): that run's id. A run is escalated at most once.
  @Column({ type: 'int', unsigned: true, nullable: true })
  escalatedFromRunId: number | null;

  // A9: see ImproveFailureCause. The sweep that escalates reads it.
  @Column({ type: 'varchar', length: 16, nullable: true })
  failureCause: ImproveFailureCause | null;

  @Column({ type: 'timestamp', nullable: true })
  finishedAt: Date | null;
}
