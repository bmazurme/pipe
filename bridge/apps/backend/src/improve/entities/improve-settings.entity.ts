import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

// Per-account switches of the Improve module.
@Entity({ name: 'improve_settings' })
export class ImproveSettings {
  @PrimaryColumn({ type: 'int', unsigned: true })
  userId: number;

  // When set, every unencrypted issue parcel that reaches Storage (a Subscription
  // push from reports) is handed to the worker with this model at once, instead
  // of waiting for someone to press "Запустить" on the Worker page.
  @Column({ type: 'varchar', length: 16, nullable: true })
  autoStartModel: string | null;

  // The model that checks the result of every Improve run that changes the repository (worker/src/review.ts): after the main model, a second one reads
  // what it did and sends it back for changes when it finds problems. null (default) = no check, the order as before.
  @Column({ type: 'varchar', length: 16, nullable: true })
  reviewModel: string | null;

  // Parcels uploaded before this moment are never auto-started — switching the
  // feature on must not suddenly run everything already sitting in Storage.
  @Column({ type: 'timestamp', nullable: true })
  autoStartSince: Date | null;

  // When CI goes red on a pull request Improve opened, start a worker on the PR's branch with the
  // failing checks (at most twice per PR) and push the fix to the same branch.
  @Column({ type: 'boolean', default: true })
  autoRepairCi: boolean;

  // A pull request that has a merge conflict with the base is closed and its issue is done again on the current base (once per issue).
  // Off by default: it closes a PR on its own, which a person may have been editing.
  @Column({ type: 'boolean', default: false })
  autoRedoConflicts: boolean;

  // A6: before a run, a cheap model reads the task and the repository and lists what is unclear; the run waits for the owner's answers when it
  // finds something blocking. 'off' (default), 'costly' (a run on an explicitly chosen Sonnet/Opus or another non-Haiku model), 'always'.
  @Column({ type: 'varchar', length: 8, default: 'off' })
  clarifyBeforeRun: 'off' | 'costly' | 'always';

  // A13: a task the router sizes at tier 3–4 is planned first (a worker writes the steps, files and risks) and waits for the owner's yes before the work
  // is done. Off by default: it adds a step and a wait to the largest tasks.
  @Column({ type: 'boolean', default: false })
  planBeforeRun: boolean;

  // A9: when a run on a cheap model fails, or CI stays red after the automatic repairs, try once more on the model a step up (haiku → sonnet → opus). Off by
  // default: it spends the plan on its own.
  @Column({ type: 'boolean', default: false })
  escalateOnFailure: boolean;

  // A9: no step up is started for a task that has already cost this much (USD, the Claude CLI's API-price figure, all its runs)…
  @Column({ type: 'double precision', default: 5 })
  escalationCapTaskUsd: number;

  // …nor while the Improve runs of the last 24 hours have cost this much in all.
  @Column({ type: 'double precision', default: 20 })
  escalationCapDayUsd: number;

  // The weekly budget (USD, the Claude CLI's API-price figure, the Improve jobs of the last 7 days): at 80 % the owner is warned, at 100 % the automation is
  // put on pause until the spend falls below it again (budget.ts). 0 = no budget.
  @Column({ type: 'double precision', default: 0 })
  weeklyBudgetUsd: number;

  // When the owner was last warned at 80 %, and when the budget last paused the automation (cleared when it resumed it) — so neither is repeated.
  @Column({ type: 'timestamp', nullable: true })
  budgetWarnedAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  budgetPausedAt: Date | null;

  // The brake on automatic issue filing (see improve-throttle.ts): proposals below this value (1–5) are not filed.
  @Column({ type: 'smallint', default: 3 })
  minValue: number;

  // Open issues of one direction at which that direction stops getting new ones.
  @Column({ type: 'smallint', default: 3 })
  maxOpenPerCategory: number;

  // New issues per 24 hours across all directions.
  @Column({ type: 'smallint', default: 5 })
  dailyIssueCap: number;

  // A5: the Monday (Moscow, YYYY-MM-DD) of the week the «what you do not accept» message was last handled for, so it goes out once a week.
  @Column({ type: 'varchar', length: 10, nullable: true })
  lastDeclineDigestWeek: string | null;

  // The Monday (Moscow, YYYY-MM-DD) of the week the «итоги недели» message was last handled for, so it goes out once a week.
  @Column({ type: 'varchar', length: 10, nullable: true })
  lastWeeklyDigestWeek: string | null;

  // A cause of failures that repeated three times in a week gets a diagnosis issue on GitHub (what repeats, examples, what to do). Off by default: it
  // writes to the repository's issue list on its own.
  @Column({ type: 'boolean', default: false })
  autoFileFailureIssues: boolean;

  // When each cause (FailureCategory) was last filed, so a closed issue that did not fix it is not reopened by a robot every day.
  @Column({ type: 'jsonb', nullable: true })
  failureIssuesFiledAt: Record<string, string> | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt: Date;
}
