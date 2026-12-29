export type StreamEventType =
  | 'message'
  | 'done'
  | 'error';

export interface StreamEvent {
  type: StreamEventType;
  data?: any;
}

export type KeyType = 'allDays' | 'holidays' | 'weekends' | 'offDays' | 'shortDays' | 'workDays' | 'hours';
export type MonthType = {
  allDays: number;
  holidays: number;
  weekends: number;
  offDays: number;
  shortDays: number;
  workDays: number;
  hours: number;
}

export type MonthKeyType = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | '11' | '12';

export type DateType = {
  calendar: Record<MonthKeyType, MonthType>;
  holidays: string[];
  shortDays: string[];
  badDays: string[];
  offDays: string[];
}
export type ReportType = {
  name: string;
  status: string;
  time: number;
  // When the issue was created, as YYYYMMDDHHMMSS in the local time of the machine reports runs on; '' when GitLab gave none.
  created: string;
};

export type SettingsType = {
  gitlabUrl: string;
  privateToken: string;
  userId: string;
  employee: string;
  company: string;
  bridgeApiUrl: string;
  // One personal bridge API key (Profile page → API keys) for everything reports
  // asks of bridge: time endpoints, parcel storage, autopilot, updates. Older
  // settings files kept a second `bridgeStorageApiKey`; getSettings folds it in.
  bridgeApiKey: string;
  // A desktop notification after 18:00 on a working day when time is missing from the month's norm (timesheet/undertime-reminder.ts).
  // Absent = on, as long as GitLab is configured here.
  undertimeReminder?: boolean;
};

// Settings → «Проверить соединение»: one probe per integration. `skip` = nothing to check
// (not configured / optional), `warn` = works but looks wrong.
export type ConnectionCheckTarget = 'gitlab' | 'github' | 'bridge';

export type ConnectionCheckItemType = {
  label: string;
  status: 'ok' | 'warn' | 'error' | 'skip';
  message: string;
};

export type ConnectionCheckResultType = {
  target: ConnectionCheckTarget;
  // Worst status of the items: error > warn > ok; skip when every item was skipped.
  status: 'ok' | 'warn' | 'error' | 'skip';
  items: ConnectionCheckItemType[];
  ms: number;
};

export type DayOffsImportType = {
  year: number;
  holidays: string[];
  shortDays: string[];
  offDays: string[];
  badDays: string[];
};

/** What bridge answers to "send the year's days off": how many dates it added, changed, and already had. */
export type DayOffsSendResultType = {
  year: number;
  created: number;
  updated: number;
  unchanged: number;
};

/** A build of reports: its id (a hash of its content), the version number people read, and the commit it was cut from. */
export type ReleaseInfoType = {
  releaseId: string;
  shortId: string;
  version: string | null;
  sourceSha?: string;
};

/** What the Update banner needs: the build that is running, the newest one bridge offers, and whether they differ. */
export type UpdateStatusType = {
  /** Null for an install that carries no release.json (older than versioning, or a git checkout). */
  current: ReleaseInfoType | null;
  latest: ReleaseInfoType | null;
  updateAvailable: boolean;
  checkedAt: string | null;
  /** Why the check could not be made (bridge not configured, unreachable…), in words for the person. */
  error: string | null;
  /** Whether this install can update itself (an install from the bridge zip can; a git work tree is updated with git). */
  selfUpdate?: { available: boolean; reason: string | null };
  /** Whether the install can go back to the version before the last update (and to what); null when there is nothing to go back to. */
  rollback?: RollbackInfoType | null;
};

/** «Back to the previous version»: possible only while the files are still those the last update left, and its backup is whole. */
export type RollbackInfoType = {
  available: boolean;
  /** Why not, in words for the person (null when available). */
  reason: string | null;
  /** The version it would go back to, as the last update recorded it. */
  toVersion: string | null;
  toReleaseId: string | null;
  /** When the update it would undo was applied. */
  updatedAt: string | null;
};

/** Where a running update stands (written by scripts/apply-update.mjs, read back by the server and shown in the banner). */
export type UpdateProgressType = {
  phase: 'downloading' | 'staged' | 'applying' | 'installing' | 'building' | 'rolling-back' | 'done' | 'failed' | 'rolled-back';
  message: string;
  releaseId: string | null;
  startedAt: string;
  updatedAt: string;
  // The server process that is downloading (phase `downloading`): a different pid later means that server was restarted and the download died with it.
  serverPid?: number;
  // The applier process (scripts/apply-update.mjs) that wrote this status — what «stop and start again» stops.
  pid?: number;
  /** 'rollback' when the owner asked to go back to the previous version (the outcome is then not «the update failed»). */
  action?: 'rollback';
};

/** What «stop and start again» did: what it stopped, and whether files are being put back (the next update waits for that to end). */
export type UpdateForceResultType = {
  stopped: string[];
  rollingBack: boolean;
};

export type BridgeReportEntry = {
  taskName: string;
  status: string;
  hours: number;
};

export type PushReportPayload = {
  year: number;
  month: number;
  entries: BridgeReportEntry[];
};

export type ProjectDictType = Record<string, string>;

export type UserType = {
  id: number;
  username: string;
}


export type ResType = {
  id: string;
  iid: string;
  title: string;
  description?: string;
  web_url?: string;
  project_id: number;
  state: string;
  created_at: string;
  time_stats?: {
    human_time_estimate: string;
  },
}

export type IssueResponse = ResType[];

export type ResultType = {
  id: string;
  iid: string;
  title: string;
  project: number;
  status: string;
  created: string;
  timeStats: string;
}

export type TrackedProjectType = {
  // For a GitLab project, its project id. For a GitHub repo (`provider:
  // 'github'`), GitHub's numeric repository id — resolved from `githubRepo`
  // when the project is added — so state keys (`<id>:<iid>`), the parcel
  // manifest's projectId and the autopilot's key parsing stay unchanged.
  gitlabProjectId: string;
  provider?: 'gitlab' | 'github';
  // 'owner/name'; required when provider is 'github'.
  githubRepo?: string;
  // Only issues carrying this label are offered for the pipeline. Defaults
  // to 'loop'.
  githubLabel?: string;
  path: string;
  baseBranch?: string;
  include?: string[];
  exclude?: string[];
};

// A project that is moving to another repository (usually with another stack): the CURRENT repository is only ever read, the TARGET
// one receives the result. A migration task (Subscription → «Миграция») sends both to the worker with a text saying which module
// has to be brought up to date or added in the target, and Pull unpacks the result into the target repository — on the task's own branch.
export type MigrationProjectType = {
  /** Assigned when the migration is added: a number from a range no GitLab or GitHub id reaches, so it can stand wherever a project id does. */
  id: string;
  name: string;
  /** The current repository — read-only, never written. */
  sourcePath: string;
  sourceInclude?: string[];
  sourceExclude?: string[];
  /** The repository the project moves to — the task branch is created here and the result unpacked here. */
  targetPath: string;
  targetBaseBranch?: string;
  targetInclude?: string[];
  targetExclude?: string[];
};

export type CreateMigrationTaskPayload = {
  migrationId: string;
  /** Which module has to be brought up to date or added in the target repository. */
  description: string;
  /** A short name for the list; made from the first line of the description when absent. */
  title?: string;
};

export type DictionaryEntryType = {
  key: string;
  value: string;
};

export type CommentTemplateType = {
  id: string;
  title: string;
  body: string;
};

export type EncryptionSettingsType = {
  enabled: boolean;
  publicKey: string;
  privateKey: string;
};

export type LeakScanModeType = 'credentials' | 'all' | 'warn';

export type SubscriptionConfigType = {
  trackedProjects: TrackedProjectType[];
  dictionary: DictionaryEntryType[];
  commentTemplates: CommentTemplateType[];
  encryption: EncryptionSettingsType;
  // What the push does when its final leak scan (right before upload) finds
  // something. 'credentials' (the default, S7): aborts when a value is a key
  // by its shape (a provider token, a PEM header, a JWT, a password in a URL),
  // and only warns about the broad heuristic findings (hostnames, emails, …),
  // which on real code are mostly false positives. 'all': aborts on any
  // finding — the sync CLI's --strict. 'warn': never aborts.
  leakScanMode?: LeakScanModeType;
  // Superseded by leakScanMode, still read when that is absent: true = 'all', false = 'warn'.
  leakScanStrict?: boolean;
  // Worker model to start automatically for a task right after its parcel is
  // pushed (bridge's POST /worker/jobs). Absent = off: today's behavior, where
  // the job has to be created by hand on bridge's Worker page.
  autoStartWorkerModel?: WorkerModelType;
  // Projects moving to another repository (Subscription → «Миграция»); absent = none.
  migrations?: MigrationProjectType[];
};

// Mirrors bridge's JobModel; @reports/shared holds types only, so the runtime
// list lives next to its users (server/subscription/config-handler.ts, the client).
export type WorkerModelType = 'sonnet' | 'opus' | 'haiku' | 'gpt' | 'deepseek' | 'qwen';

// Everything a user configures by hand, bundled for moving to a new machine
// in one file — the calendar's holidays/shortDays/badDays are deliberately
// left out: those come from bridge (see DayOffsImportType/importDayOffs),
// not from the user, so re-importing them here would just be stale data
// racing the real source. offDaysByYear only carries the personal
// exceptions the user actually added (addOffDays).
export type SettingsBundleType = {
  version: number;
  exportedAt: string;
  settings: SettingsType;
  subscriptionConfig: SubscriptionConfigType;
  projectDict: ProjectDictType;
  offDaysByYear: Record<string, string[]>;
};

// Re-exported from @pipe/protocol/state (IMPROVEMENTS_HARNESS.md 6.1) — the
// one authoritative shape, shared with sync's and harness's own readers of
// the same state-file family, instead of a hand-copied type that could
// silently drift from what's actually written. Safe to import here (client
// included): @pipe/protocol/state only pulls in zod, nothing Node-specific
// like the bare @pipe/protocol barrel's encryption.ts does.
import type { SubscriptionStep as SubscriptionStepType, SubscriptionStateEntry as SubscriptionStateEntryType } from '@pipe/protocol/state';
export type { SubscriptionStepType, SubscriptionStateEntryType };

export type SubscriptionIssueType = {
  id: string;
  iid: string;
  projectId: number;
  projectName: string;
  title: string;
  description: string;
  webUrl: string;
  timeEstimate: string;
  state: string;
  status: string;
  tracked: boolean;
  source?: 'gitlab' | 'github';
  /** 'migration' for a task that moves a module into the target repository of a migration project. */
  kind?: 'migration';
  subscription?: SubscriptionStateEntryType;
};

export type SubscriptionPublishPayload = {
  templateId?: string;
  comment?: string;
  timeEstimate?: string;
  /** GitLab task with a branch: open (or find) a merge request "Closes #iid". Ignored for GitHub and manual tasks. */
  openMergeRequest?: boolean;
};

// Mirrors @pipe/protocol's LeakFinding structurally, declared independently
// rather than imported — reports' client has no dependency on @pipe/protocol
// at all (unlike bridge's frontend), and this type only needs to travel as
// plain JSON over the wire.
export type LeakFindingType = {
  source: string;
  line: number;
  kind: 'email' | 'ip' | 'hostname' | 'token' | 'secret';
  match: string;
};

// GET .../draft's response — the anonymized title/description a push would
// send, without actually sending it, so the client can show/edit it first.
export type SubscriptionDraftType = {
  issueId: string;
  projectId: number;
  title: string;
  description: string;
  leaks: LeakFindingType[];
  /** For a migration task: what the parcel will carry from each repository. */
  migration?: { name: string; sourcePath: string; targetPath: string; sourceFiles: number; targetFiles: number };
};

// Body for both POST .../push (real or manual issue) and
// POST /subscription/issues/manual (create a manual one).
export type SubscriptionPushPayload = {
  issueId: string;
  projectId: number;
  title: string;
  description: string;
  /** Files the person attached (base64): pictures travel as issue images, anything else (.msg, .json, …) as issue-attachments/. */
  attachments?: { name: string; base64: string }[];
  /**
   * «Всё равно отправить»: the person has seen what the leak check found and says it is not a secret (a variable in a URL, an
   * example). The check still runs and still warns; it just does not stop this push.
   */
  confirmLeaks?: boolean;
};

/** Starts the error of a push the leak check stopped — the client recognises it by this and offers «Всё равно отправить». */
export const LEAK_ABORT_MARKER = 'leakScanStrict:';

export type CreateManualSubscriptionIssuePayload = {
  gitlabProjectId: string;
  title: string;
  description: string;
};

// Body/response for POST /subscription/purge/apply — reports' own
// paste-text-get-(de)anonymized-result page, equivalent to bridge's Purge
// Apply tab but running server-side (reports' client has no @pipe/protocol
// dependency, unlike bridge's frontend).
export type PurgeApplyPayload = {
  text: string;
  direction: 'toRemote' | 'toLocal';
};

export type PurgeApplyResultType = {
  result: string;
  count: number;
  leaks: LeakFindingType[];
};

// Analysis (SELF_IMPROVEMENT_PLAN.md stage 4): the backlog a worker run
// proposes, read back from the analysis task's branch for review.
export type BacklogRiskType = 'low' | 'medium' | 'high';

export type BacklogItemType = {
  title: string;
  body: string;
  risk: BacklogRiskType;
  // Set when an existing issue (open or closed) already has this title.
  duplicateOf?: number;
};

export type BacklogType = {
  items: BacklogItemType[];
  branch: string;
};

export type CreateBacklogIssuesPayload = {
  // Indices into BacklogType.items the user ticked.
  indices: number[];
};

export type CreatedIssueType = { number: number; url: string; title: string };

export type CreateBacklogIssuesResult = {
  created: CreatedIssueType[];
  skipped: { title: string; reason: string }[];
};

export type AnalysisKindType = 'general' | 'uiux' | 'security' | 'tests' | 'performance' | 'docs' | 'reliability';

export type StartAnalysisPayload = {
  // Tracked GitHub project (its gitlabProjectId / numeric repo id).
  projectId: string;
  // What to look for. Absent = a general review (the original behavior).
  kind?: AnalysisKindType;
  // Repo-relative path to restrict the review to, e.g. `bridge/apps/frontend`.
  // Absent or empty = the whole repository.
  module?: string;
};

export type AnalysisModulesType = { modules: string[] };


// ---- GitLab group milestones (the «GitLab» page) ----

export type GitlabGroupType = { id: number; name: string; fullPath: string };

export type MilestoneStateType = 'active' | 'closed';

export type GitlabMilestoneType = {
  id: number;
  title: string;
  description: string;
  // ISO dates (YYYY-MM-DD) as GitLab keeps them; null when the milestone has none.
  startDate: string | null;
  dueDate: string | null;
  state: MilestoneStateType;
  webUrl: string;
};

export type MilestoneInputType = {
  title: string;
  description?: string;
  startDate?: string | null;
  dueDate?: string | null;
};

export type MilestoneUpdateType = Partial<MilestoneInputType> & { state?: MilestoneStateType };

export type YearMilestonesResultType = {
  created: string[];
  // Already in the group (same title): left untouched.
  skipped: string[];
  failed: { title: string; reason: string }[];
};

// «Недосписанное время»: what GitLab says was logged day by day against the norm of the production calendar.
export type UndertimeDayType = {
  date: string;
  /** Hours the calendar expects that day (0 on a day off). */
  expected: number;
  /** Hours logged that day. */
  logged: number;
  deficit: number;
  /** The day is over (it is before today). */
  past: boolean;
};

export type UndertimeWeekType = {
  /** Monday of the week, YYYY-MM-DD. */
  start: string;
  expected: number;
  logged: number;
  /** Hours short on the days of this week that are already over. */
  deficit: number;
};

// A draft of the time to log for one day, made from what GitLab says was done that day (pushes, merge requests, issues, comments). Only a suggestion:
// nothing is logged until the person has seen the hours and confirmed.
export type TimesheetDraftItemType = {
  projectId: number;
  kind: 'Issue' | 'MergeRequest';
  iid: number;
  title: string;
  /** Suggested hours, in quarters. */
  hours: number;
  /** What was done there, in words («коммитов: 3», «MR: accepted»). */
  reasons: string[];
};

export type TimesheetDraftType = {
  date: string;
  expected: number;
  logged: number;
  /** What the day is short by (expected − logged, never below 0). */
  missing: number;
  /** How many events of that day were recognised as work on an issue or a merge request. */
  activities: number;
  items: TimesheetDraftItemType[];
};

export type TimesheetApplyEntryType = {
  projectId: number;
  kind: 'Issue' | 'MergeRequest';
  iid: number;
  hours: number;
};

export type TimesheetApplyResultType = {
  date: string;
  results: {
    projectId: number;
    kind: 'Issue' | 'MergeRequest';
    iid: number;
    hours: number;
    ok: boolean;
    error?: string;
    /** GitLab's id of the entry that was logged (gid://gitlab/Timelog/…): what «undo» is asked with. */
    timelogId?: string;
  }[];
};

/** The drafts of every past day of a month that is short of its norm, one per day, oldest first. */
export type TimesheetMonthDraftType = {
  year: number;
  month: number;
  days: TimesheetDraftType[];
  /** Short days that are older than the two months a draft goes back: not offered here, to be logged by hand. */
  skippedOld: number;
};

export type TimesheetMonthApplyResultType = {
  days: TimesheetApplyResultType[];
};

/** One thing time was logged on, on one day, as GitLab has it (the entries of the same task and day are added up). */
export type TimesheetLogEntryType = {
  date: string;
  kind: 'Issue' | 'MergeRequest';
  /** «group/project#12» (an issue) or «group/project!7» (a merge request). */
  reference: string;
  title: string;
  url: string;
  /** Hours, to the minute: 1.25 = 1 h 15 min. Negative when time was taken back. */
  hours: number;
  /** What the person wrote in the entries («/spend 2h fixed login»), each once. */
  summaries: string[];
};

/** What was actually logged in a month, entry by entry: the file the month is handed in with. */
export type TimesheetMonthLogType = {
  year: number;
  month: number;
  entries: TimesheetLogEntryType[];
  totalHours: number;
};

export type TimesheetUndoResultType = {
  results: { id: string; ok: boolean; error?: string }[];
};

export type UndertimeType = {
  year: number;
  month: number;
  norm: number;
  logged: number;
  /** norm − logged for the whole month, never below 0. */
  deficit: number;
  /** Hours short on the days that are over, each day on its own. */
  missed: number;
  missedDays: string[];
  weeks: UndertimeWeekType[];
  remainingWorkDays: number;
  /** Hours a remaining working day has to carry to close the month at the norm; null when no working day is left. */
  perDayToCatchUp: number | null;
  /** The month is nearly over and the norm is not reached. */
  reminder: boolean;
  days: UndertimeDayType[];
};

