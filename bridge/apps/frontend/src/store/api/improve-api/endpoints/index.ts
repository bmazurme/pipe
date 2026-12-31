import improveApi from '..';

export type ImproveRunStatus =
  | 'preparing'
  | 'queued'
  | 'running'
  | 'publishing'
  /** A6: a cheap model is reading the task before the run… */
  | 'clarifying'
  /** …and found something only the owner can decide: the run waits for the answers. */
  | 'awaiting_answer'
  /** A13: a worker is writing the plan of a large task… */
  | 'planning'
  /** …and the plan waits for the owner's yes or no. */
  | 'awaiting_plan'
  | 'pr_open'
  | 'pr_updated'
  // Only ever set by Lab (a worker asked to open a GitHub Issue instead of a pull request); listed here since
  // Lab's own run status reuses this same label/theme map.
  | 'issue_open'
  | 'analyzed'
  | 'no_changes'
  | 'failed'
  | 'cancelled';

export interface ImproveSettings {
  autoStartModel: string | null;
  /** A second model that checks the result of every run that changes the repository; null = no check. */
  reviewModel: string | null;
  /** Fix a red CI on the PRs Improve opened (a worker on the PR's branch, twice at most). */
  autoRepairCi: boolean;
  /** Close an Improve PR that conflicts with the base and do its issue again on the current base (once per issue). */
  autoRedoConflicts: boolean;
  /** A6: read the task with a cheap model before the run and wait for the owner's answers to what is blocking. */
  clarifyBeforeRun: 'off' | 'costly' | 'always';
  /** A13: a task of tier 3–4 is planned first, and waits for the owner's yes before the work is done. */
  planBeforeRun: boolean;
  /** A cause of failures that repeated three times in a week gets a diagnosis issue on GitHub (no `loop` label — a person reads it). */
  autoFileFailureIssues: boolean;
  /** The weekly budget of Improve runs (USD, the CLI's figure): a warning at 80 %, the automation on pause at 100 %. 0 = none. */
  weeklyBudgetUsd: number;
  /** What the Improve jobs of the last 7 days have cost so far (a floor: a job that reported no cost counts for nothing). */
  budgetSpentWeekUsd: number;
  /** A9: when a run on a cheap model fails, or CI stays red after the automatic repairs, try once more on the model a step up. */
  escalateOnFailure: boolean;
  /** A9: no step up for a task that has already cost this much (USD, all its runs)… */
  escalationCapTaskUsd: number;
  /** …nor while the Improve runs of the last 24 hours have cost this much in all. */
  escalationCapDayUsd: number;
  /** What the last 24 hours of Improve runs have cost so far (a floor: a job that reported no cost counts for nothing). */
  escalationSpentDayUsd: number;
  /** The brake on automatic issue filing: proposals worth less than this (1–5) are not filed. */
  minValue: number;
  /** Open issues of one direction at which that direction waits. */
  maxOpenPerCategory: number;
  /** New issues per 24 hours across all directions. */
  dailyIssueCap: number;
}

export interface ImproveStatus {
  configured: boolean;
  repo: string | null;
  baseBranch: string;
  label: string;
  models: string[];
}

export type AnalysisCategory = 'general' | 'uiux' | 'security' | 'performance' | 'reliability' | 'tests' | 'docs' | 'architecture' | 'refactoring' | 'features';

export interface AnalysisItem {
  category: AnalysisCategory;
  title: string;
  risk: 'low' | 'medium' | 'high';
  body: string;
  issueNumber?: number;
  duplicateOf?: number;
  started?: boolean;
  /** 1–5: what the owner gains; absent on analyses made before the field existed. */
  value?: number;
  /** Rough size of the change: s, m or l. */
  effort?: 's' | 'm' | 'l';
  /** Why the filing brake held this proposal back. */
  skipped?: string;
  /** The owner turned it down; it is never filed while this is set, and the next analysis is told why. */
  declined?: { reason: DeclineReason; at: string };
}

export type DeclineReason = 'too-small' | 'wrong' | 'duplicate' | 'not-now' | 'already-done';

export interface ImproveRun {
  id: number;
  userId: number;
  /** 'repair' = an automatic fix of a red CI on the PR of an earlier run. */
  kind: 'issue' | 'analysis' | 'repair';
  /** JSON `{categories, autoCreate, items}` — analysis runs only. */
  result?: string | null;
  /** Set by the list, which leaves `result` out; fetch the run by id for it. */
  hasResult?: boolean;
  issueNumber: number | null;
  issueTitle: string;
  /** The model the job runs on; for an 'auto' run, what the router chose once it had. */
  model: string;
  /** Set on an 'auto' issue run once the router has chosen: the model and why, in words. */
  routing?: { model: string; source: 'rule' | 'classifier' | 'fallback' | 'executor'; reason: string; tier?: number; needsGenerated?: boolean; rule?: string } | null;
  trigger: 'manual' | 'schedule' | 'ci' | 'chat' | 'conflict' | 'escalation';
  /** A9: set on a run that is the one more attempt a step up, after this run. */
  escalatedFromRunId?: number | null;
  scheduleId: number | null;
  status: ImproveRunStatus;
  jobId: number | null;
  branch: string | null;
  prNumber: number | null;
  prUrl: string | null;
  note: string | null;
  error: string | null;
  /** The worker's own check verdict before the PR (latest attempt); absent for older runs and repairs. */
  verification?: { status: 'passed' | 'failed' | 'unverified'; summary: string; notVerified: string[] } | null;
  /** A13: the plan of a large task (set once it is written; the owner's earlier answers only while it is being written). */
  plan?: RunPlan | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface RunPlan {
  summary?: string;
  steps?: Array<{ title: string; files: string[]; check: string }>;
  risks?: string[];
  tier?: number | null;
}

export interface ImproveIssue {
  number: number;
  title: string;
  body: string;
  htmlUrl: string;
  createdAt: string;
  labels: string[];
  run: ImproveRun | null;
}

export interface ImproveSchedule {
  id: number;
  name: string;
  enabled: boolean;
  hour: number;
  minute: number;
  timezone: string;
  count: number;
  model: string;
  label: string;
  kind: 'issues' | 'analysis';
  categories: string | null;
  autoCreateIssues: boolean;
  autoStartIssues: boolean;
  /** Analysis only: skip a night when the base branch has no new commits. */
  onlyOnNewCommits?: boolean;
  /** A saved Context attached to every run of this schedule, or null. */
  contextId: number | null;
  /** ISO weekdays (1 = Mon … 7 = Sun) it fires on; null = every day. */
  weekdays: number[] | null;
  lastRunAt: string | null;
  lastResult: string | null;
}

export type ImproveScheduleInput = Omit<ImproveSchedule, 'id' | 'lastRunAt' | 'lastResult' | 'label' | 'kind' | 'categories' | 'autoCreateIssues' | 'autoStartIssues' | 'onlyOnNewCommits' | 'contextId' | 'weekdays'> & {
  /** null or omitted = every day. */
  weekdays?: number[] | null;
  kind?: 'issues' | 'analysis';
  categories?: string[];
  autoCreateIssues?: boolean;
  autoStartIssues?: boolean;
  onlyOnNewCommits?: boolean;
  /** null detaches the context; omitted leaves none/keeps the server's value on create. */
  contextId?: number | null;
};

function errorMessage(fallback: string) {
  return (response: { data?: unknown }) => (response.data as { message?: string } | undefined)?.message ?? fallback;
}

export interface PrReview {
  number: number;
  title: string;
  url: string;
  risk: { level: 'low' | 'medium' | 'high'; text: string };
  diff: {
    files: number;
    additions: number;
    deletions: number;
    areas: Array<{ name: string; files: number }>;
    largest: Array<{ path: string; additions: number; deletions: number }>;
  };
  /** Worth a look before merging, drawn from the files. */
  attention: string[];
  checked: string[];
  notChecked: string[];
  run: {
    model: string;
    tier: number | null;
    trigger: string;
    attempts: number;
    ciRepairs: number;
    escalated: boolean;
    workMinutes: number | null;
    costUsd: number | null;
  } | null;
  improveUrl: string | null;
}

export type KnowledgeTarget = 'claude-md' | 'docs';

export interface KnowledgeInput {
  title: string;
  text: string;
  target: KnowledgeTarget;
  /** Where it came from, for the pull request's description. */
  source?: string;
}

export interface SavedKnowledge {
  number: number;
  url: string;
  branch: string;
  path: string;
}

export interface LoopControlState {
  paused: boolean;
  reason: string | null;
  /** 'telegram' | 'owner' | 'deploy' (a release that was rolled back) | 'budget' (the weekly budget of Improve is used up). */
  pausedBy: string | null;
  pausedAt: string | null;
}

/** What one group of pull requests (all of them, one model, one size tier) came to; the same figures as the backend's `quality.ts`. */
export interface QualityFigures {
  opened: number;
  merged: number;
  closed: number;
  open: number;
  /** 0–1, null when no first CI has finished. */
  firstGreenRate: number | null;
  repairsPerMerged: number | null;
  medianHoursToMerge: number | null;
  costPerMergedUsd: number | null;
  withoutCost: number;
  revertRate: number | null;
}

export interface QualityGroup extends QualityFigures {
  /** The model's name, or the tier number, or `none` for a run on a fixed model (not routed). */
  key: string;
}

/** A9: does the ladder pay — the pull requests that needed a step up, against starting on the stronger model straight away. */
export interface EscalationFigures {
  prs: number;
  merged: number;
  closed: number;
  open: number;
  costUsd: number | null;
  costPerMergedUsd: number | null;
  directCostPerMergedUsd: number | null;
  directMerged: number;
  started: number;
  endedWithoutPr: number;
}

export interface QualityView {
  days: number;
  total: QualityFigures;
  escalation: EscalationFigures;
  byModel: QualityGroup[];
  byTier: QualityGroup[];
}

/** A5: why the owner said no, counted per reason. */
export type ReasonCounts = Record<DeclineReason, number>;

export interface ProposalCategoryFigures {
  category: string;
  made: number;
  /** Filed as an issue or started. */
  accepted: number;
  declined: number;
  duplicate: number;
  /** Nothing has happened to it: it waits for the owner. */
  pending: number;
  declinedByReason: ReasonCounts;
  /** accepted / (accepted + declined); null when nothing was decided. */
  acceptedRate: number | null;
}

export type ProposalFigures = Omit<ProposalCategoryFigures, 'category'> & { byCategory: ProposalCategoryFigures[] };

export interface ClosedPrView {
  prNumber: number;
  title: string;
  closedAt: string | null;
  reason: DeclineReason | null;
}

export interface ClosedFigures {
  total: number;
  withReason: number;
  byReason: ReasonCounts;
  recent: ClosedPrView[];
}

/** A5: what the owner does with the analysis proposals, and why pull requests are closed unmerged. */
export interface ProposalsView {
  days: number;
  proposals: ProposalFigures;
  closed: ClosedFigures;
}

export type FailureCategory =
  | 'infra'
  | 'provider'
  | 'limit'
  | 'auth'
  | 'github-rights'
  | 'check'
  | 'size'
  | 'no-result'
  | 'prepare'
  | 'other';

export interface FailureExample {
  runId: number;
  issueNumber: number | null;
  model: string;
  at: string;
  error: string;
}

export interface FailureCategoryFigures {
  category: FailureCategory;
  label: string;
  advice: string;
  count: number;
  /** Share of the failed runs of the period, 0–1. */
  share: number;
  lastWeek: number;
  examples: FailureExample[];
}

export interface FailureModelFigures {
  model: string;
  runs: number;
  failed: number;
  failureRate: number;
}

/** Why runs fail: the failed runs of the period by cause. */
export interface FailuresView {
  days: number;
  runs: number;
  failed: number;
  failureRate: number | null;
  categories: FailureCategoryFigures[];
  byModel: FailureModelFigures[];
  /** Causes that keep coming back (said in a sentence each). */
  repeating: string[];
}

/** What the runs of the period cost (the worker job's own figure — an API-price equivalent) and how much of it bought nothing. */
export interface CostView {
  days: number;
  runs: number;
  /** Runs that reported a cost; the rest are not in the sums. */
  priced: number;
  totalUsd: number;
  wastedUsd: number;
  wastedShare: number | null;
  byKind: { kind: string; runs: number; usd: number }[];
  byModel: { model: string; runs: number; priced: number; usd: number; wastedUsd: number; avgUsd: number | null }[];
  wastedByCause: { category: FailureCategory; label: string; runs: number; usd: number }[];
  byWeek: { weekStart: string; usd: number; wastedUsd: number }[];
  lastWeekUsd: number;
  previousWeekUsd: number;
  priciest: { runId: number; issueNumber: number | null; kind: string; model: string; status: string; usd: number; at: string }[];
}

export type CardVerdict = 'solid' | 'weak' | 'thin';

/** A10: what one model closes at one size tier, from the pull requests that were started on it. */
export interface ModelCell {
  model: string;
  tier: number;
  prs: number;
  merged: number;
  closed: number;
  open: number;
  /** Times this model was not enough here and the work was retried a step up. */
  stepUps: number;
  closeRate: number | null;
  samples: number;
  firstGreenRate: number | null;
  repairsPerMerged: number | null;
  revertRate: number | null;
  medianWorkMinutes: number | null;
  costPerMergedUsd: number | null;
  verdict: CardVerdict;
}

export type AdviceStatus = 'keep' | 'switch' | 'collect' | 'no-data';

export interface TierAdvice {
  tier: number;
  current: string;
  status: AdviceStatus;
  suggested?: string;
  reason: string;
}

export interface ModelCards {
  days: number;
  cells: ModelCell[];
  advice: TierAdvice[];
  rules: { minSamples: number; solidCloseRate: number; solidFirstGreenRate: number; maxRevertRate: number; cheaperRatio: number };
}

const improveApiEndpoints = improveApi.injectEndpoints({
  endpoints: (builder) => ({
    // The kill-switch of the automation.
    getLoopControl: builder.query<LoopControlState, void>({ query: () => 'loop/control', providesTags: ['LoopControl'] }),
    pauseLoop: builder.mutation<LoopControlState, { reason?: string }>({
      query: (body) => ({ url: 'loop/control/pause', method: 'POST', body }),
      invalidatesTags: ['LoopControl'],
    }),
    resumeLoop: builder.mutation<LoopControlState, void>({
      query: () => ({ url: 'loop/control/resume', method: 'POST' }),
      invalidatesTags: ['LoopControl'],
    }),
    getImproveStatus: builder.query<ImproveStatus, void>({ query: () => 'improve/status' }),
    listImproveIssues: builder.query<{ issues: ImproveIssue[]; staleSince: string | null }, { all?: boolean; fresh?: boolean } | void>({
      query: (arg) => {
        const params = [arg && arg.all ? 'all=1' : '', arg && arg.fresh ? 'fresh=1' : ''].filter(Boolean);

        return params.length ? `improve/issues?${params.join('&')}` : 'improve/issues';
      },
      // `fresh` only changes how the server answers, so it shares the cache entry with the plain query.
      serializeQueryArgs: ({ endpointName, queryArgs }) => `${endpointName}(${queryArgs && queryArgs.all ? 'all' : ''})`,
      // X-Issues-Stale-Since is set when GitHub failed and bridge served its last good list.
      transformResponse: (issues: ImproveIssue[], meta: { response?: Response } | undefined) => ({
        issues,
        staleSince: meta?.response?.headers.get('X-Issues-Stale-Since') ?? null,
      }),
      providesTags: ['ImproveIssues'],
      transformErrorResponse: errorMessage('Не удалось загрузить задачи'),
    }),
    createImproveIssue: builder.mutation<
      { number: number; htmlUrl: string; missingLabels: string[]; run?: ImproveRun },
      { title: string; body?: string; model?: string; start?: boolean; contextId?: number | null }
    >({
      query: (body) => ({ url: 'improve/issues', method: 'POST', body }),
      invalidatesTags: ['ImproveIssues', 'ImproveRuns'],
    }),
    // A1: how good the assistant is, in numbers (first-attempt CI, repairs, time to merge, cost per merged pull request, reverts).
    getImproveQuality: builder.query<QualityView, number>({
      query: (days) => `improve/quality?days=${days}`,
      providesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось загрузить показатели качества'),
    }),
    // A5: what the owner takes and turns down of the analysis proposals, and the reasons given for closing pull requests unmerged.
    getImproveProposals: builder.query<ProposalsView, number>({
      query: (days) => `improve/quality/proposals?days=${days}`,
      providesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось загрузить предложения'),
    }),
    // Why runs fail: the failed runs of the period by cause, with examples, per-model failure rate and the causes that keep repeating.
    getImproveFailures: builder.query<FailuresView, number>({
      query: (days) => `improve/quality/failures?days=${days}`,
      providesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось загрузить причины сбоев'),
    }),
    // What the runs cost over the period, by kind, model, week and failure cause, and how much of it went to runs that ended with nothing.
    getImproveCost: builder.query<CostView, number>({
      query: (days) => `improve/quality/cost?days=${days}`,
      providesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось загрузить расход'),
    }),
    // One click: why this pull request was closed without a merge (the next analysis is told), or the answer taken back.
    setImproveCloseReason: builder.mutation<ClosedPrView, { prNumber: number; reason: DeclineReason | null }>({
      query: ({ prNumber, reason }) => ({ url: `improve/quality/prs/${prNumber}/close-reason`, method: reason ? 'POST' : 'DELETE', body: reason ? { reason } : undefined }),
      invalidatesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось сохранить причину'),
    }),
    // A10: model cards — what each model closes at each tier, and the router's table checked against them (advice only).
    getImproveModelCards: builder.query<ModelCards, number>({
      query: (days) => `improve/quality/model-cards?days=${days}`,
      providesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось загрузить карточки моделей'),
    }),
    // A8: «сохранить как постоянное знание» — a pull request that adds the entry to CLAUDE.md or docs/knowledge.md.
    saveKnowledge: builder.mutation<SavedKnowledge, KnowledgeInput>({
      query: (body) => ({ url: 'improve/knowledge', method: 'POST', body }),
      transformErrorResponse: errorMessage('Не удалось открыть PR'),
    }),
    refreshImproveQuality: builder.mutation<{ checked: number; remaining: number }, void>({
      query: () => ({ url: 'improve/quality/refresh', method: 'POST' }),
      invalidatesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось обновить данные из GitHub'),
    }),
    listImproveRuns: builder.query<ImproveRun[], void>({
      query: () => 'improve/runs',
      providesTags: ['ImproveRuns'],
    }),
    getImproveRun: builder.query<ImproveRun, number>({
      query: (id) => `improve/runs/${id}`,
      providesTags: (_result, _error, id) => [{ type: 'ImproveRuns', id }],
    }),
    startImproveRun: builder.mutation<ImproveRun, { issueNumber: number; model: string; contextId?: number | null }>({
      query: (body) => ({ url: 'improve/runs', method: 'POST', body }),
      invalidatesTags: ['ImproveIssues', 'ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось запустить'),
    }),
    // The chat's "fix this PR" card, after the person confirmed it there.
    startImprovePrFix: builder.mutation<ImproveRun, { prNumber: number; instruction: string; model: string }>({
      query: (body) => ({ url: 'improve/pr-fix', method: 'POST', body }),
      invalidatesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось запустить правку'),
    }),
    // A12: the review card of a pull request — the change in a few lines, its risk, what was and was not checked, what the run cost.
    getImprovePrReview: builder.query<PrReview, number>({
      query: (number) => `improve/prs/${number}/review`,
      transformErrorResponse: errorMessage('Не удалось собрать карточку PR'),
    }),
    // The chat's "merge this PR" card, after the person confirmed it there.
    startImprovePrMerge: builder.mutation<
      { merged: boolean; reason: string; prUrl?: string; baseRef?: string },
      { prNumber: number }
    >({
      query: (body) => ({ url: 'improve/pr-merge', method: 'POST', body }),
      transformErrorResponse: errorMessage('Не удалось смержить PR'),
    }),
    cancelImproveRun: builder.mutation<ImproveRun, number>({
      query: (id) => ({ url: `improve/runs/${id}/cancel`, method: 'POST' }),
      invalidatesTags: ['ImproveIssues', 'ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось остановить'),
    }),
    // A6: a run waiting for answers starts now, with the answers there are.
    continueImproveRun: builder.mutation<ImproveRun, number>({
      query: (id) => ({ url: `improve/runs/${id}/continue`, method: 'POST' }),
      invalidatesTags: ['ImproveIssues', 'ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось запустить'),
    }),
    // A13: the owner's answer to the plan of a large task — yes starts the work by it, no stops the run.
    approveImprovePlan: builder.mutation<ImproveRun, number>({
      query: (id) => ({ url: `improve/runs/${id}/plan/approve`, method: 'POST' }),
      invalidatesTags: ['ImproveIssues', 'ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось принять план'),
    }),
    rejectImprovePlan: builder.mutation<ImproveRun, number>({
      query: (id) => ({ url: `improve/runs/${id}/plan/reject`, method: 'POST' }),
      invalidatesTags: ['ImproveIssues', 'ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось отклонить план'),
    }),
    retryImprovePublish: builder.mutation<ImproveRun, number>({
      query: (id) => ({ url: `improve/runs/${id}/retry-publish`, method: 'POST' }),
      invalidatesTags: ['ImproveIssues', 'ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось повторить публикацию'),
    }),
    startImproveAnalysis: builder.mutation<ImproveRun, { model: string; categories: string[]; autoCreate: boolean; autoStart?: boolean; contextId?: number | null }>({
      query: (body) => ({ url: 'improve/analysis', method: 'POST', body }),
      invalidatesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось запустить анализ'),
    }),
    startImproveMany: builder.mutation<{ started: number[]; skipped: string[] }, { issueNumbers: number[]; model: string; contextId?: number | null }>({
      query: (body) => ({ url: 'improve/runs/batch', method: 'POST', body }),
      invalidatesTags: ['ImproveIssues', 'ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось запустить'),
    }),
    startImproveItems: builder.mutation<ImproveRun, { id: number; model: string; indices?: number[]; contextId?: number | null }>({
      query: ({ id, ...body }) => ({ url: `improve/runs/${id}/start-items`, method: 'POST', body }),
      invalidatesTags: ['ImproveIssues', 'ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось взять в работу'),
    }),
    createImproveIssues: builder.mutation<ImproveRun, { id: number; indices?: number[] }>({
      query: ({ id, indices }) => ({ url: `improve/runs/${id}/create-issues`, method: 'POST', body: { indices } }),
      invalidatesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось создать задачи'),
    }),
    // A proposal turned down with a reason (the next analysis is told why), or the decision taken back.
    declineImproveItem: builder.mutation<ImproveRun, { id: number; index: number; reason: DeclineReason }>({
      query: ({ id, index, reason }) => ({ url: `improve/runs/${id}/items/${index}/decline`, method: 'POST', body: { reason } }),
      invalidatesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось отклонить предложение'),
    }),
    restoreImproveItem: builder.mutation<ImproveRun, { id: number; index: number }>({
      query: ({ id, index }) => ({ url: `improve/runs/${id}/items/${index}/decline`, method: 'DELETE' }),
      invalidatesTags: ['ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось вернуть предложение'),
    }),
    listImproveSchedules: builder.query<ImproveSchedule[], void>({
      query: () => 'improve/schedules',
      providesTags: ['ImproveSchedules'],
    }),
    saveImproveSchedule: builder.mutation<ImproveSchedule, { id?: number; input: ImproveScheduleInput }>({
      query: ({ id, input }) => ({ url: id ? `improve/schedules/${id}` : 'improve/schedules', method: id ? 'PUT' : 'POST', body: input }),
      invalidatesTags: ['ImproveSchedules'],
      transformErrorResponse: errorMessage('Не удалось сохранить расписание'),
    }),
    deleteImproveSchedule: builder.mutation<void, number>({
      query: (id) => ({ url: `improve/schedules/${id}`, method: 'DELETE' }),
      invalidatesTags: ['ImproveSchedules'],
    }),
    runImproveScheduleNow: builder.mutation<{ started: number[]; skipped: string[] }, number>({
      query: (id) => ({ url: `improve/schedules/${id}/run`, method: 'POST' }),
      invalidatesTags: ['ImproveSchedules', 'ImproveIssues', 'ImproveRuns'],
      transformErrorResponse: errorMessage('Не удалось запустить расписание'),
    }),
    getImproveSettings: builder.query<ImproveSettings, void>({
      query: () => 'improve/settings',
      providesTags: ['ImproveSettings'],
    }),
    // Each switch is saved on its own: a field that is left out keeps the stored value.
    saveImproveSettings: builder.mutation<ImproveSettings, Partial<ImproveSettings>>({
      query: (body) => ({ url: 'improve/settings', method: 'PUT', body }),
      invalidatesTags: ['ImproveSettings'],
    }),
  }),
});

export const {
  useContinueImproveRunMutation,
  useApproveImprovePlanMutation,
  useRejectImprovePlanMutation,
  useGetImproveQualityQuery,
  useGetImproveProposalsQuery,
  useGetImproveFailuresQuery,
  useGetImproveCostQuery,
  useSetImproveCloseReasonMutation,
  useGetImproveModelCardsQuery,
  useSaveKnowledgeMutation,
  useRefreshImproveQualityMutation,
  useGetLoopControlQuery,
  usePauseLoopMutation,
  useResumeLoopMutation,
  useGetImproveStatusQuery,
  useListImproveIssuesQuery,
  useLazyListImproveIssuesQuery,
  useCreateImproveIssueMutation,
  useListImproveRunsQuery,
  useGetImproveRunQuery,
  useStartImproveRunMutation,
  useStartImprovePrFixMutation,
  useStartImprovePrMergeMutation,
  useGetImprovePrReviewQuery,
  useCancelImproveRunMutation,
  useRetryImprovePublishMutation,
  useStartImproveAnalysisMutation,
  useStartImproveManyMutation,
  useStartImproveItemsMutation,
  useCreateImproveIssuesMutation,
  useDeclineImproveItemMutation,
  useRestoreImproveItemMutation,
  useListImproveSchedulesQuery,
  useSaveImproveScheduleMutation,
  useDeleteImproveScheduleMutation,
  useRunImproveScheduleNowMutation,
  useGetImproveSettingsQuery,
  useSaveImproveSettingsMutation,
} = improveApiEndpoints;
export { improveApiEndpoints };
