import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncStatePaths } from '@pipe/protocol/state';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYNC_PATHS = syncStatePaths(path.resolve(__dirname, '..', '..', 'sync'));

// Deliberately reuses sync's own credential/config files rather than
// inventing a third set (IMPROVEMENTS_HARNESS.md 1.1 names this explicitly:
// "через API-ключ bridge, тот же механизм, что у sync/worker") — harness
// has no bridge account concept of its own, it just borrows whatever this
// machine already logged sync-cli into. A refresh-token login still works
// for sync itself, but a live check here needs the static API key
// specifically (no refresh-rotation dance for what's meant to be a cheap,
// read-only, non-interactive report).
export interface BridgeLiveConfigPaths {
  syncCredentials: string;
  syncConfig: string;
}

// Same override-ability as collect.ts's StatusPaths/DEFAULT_PATHS — lets
// tests point this at fixture files instead of this machine's real
// sync/.sync-credentials.json.
export const DEFAULT_BRIDGE_LIVE_CONFIG_PATHS: BridgeLiveConfigPaths = {
  syncCredentials: SYNC_PATHS.credentials,
  syncConfig: SYNC_PATHS.config,
};

const API_TIMEOUT_MS = 20_000;

export interface BridgeLiveConfig {
  apiUrl: string;
  apiKey: string;
}

// Returns undefined (not a thrown error) when there's simply nothing to log
// in with yet — same "absence is fine, malformed is an error" split
// collect.ts's readValidatedJson already uses for the other state files.
export function loadBridgeLiveConfig(
  paths: BridgeLiveConfigPaths = DEFAULT_BRIDGE_LIVE_CONFIG_PATHS,
): BridgeLiveConfig | undefined {
  if (!existsSync(paths.syncCredentials) || !existsSync(paths.syncConfig)) return undefined;

  const credentials = JSON.parse(readFileSync(paths.syncCredentials, 'utf-8')) as { apiKey?: string };
  if (!credentials.apiKey) return undefined;

  const config = JSON.parse(readFileSync(paths.syncConfig, 'utf-8')) as { bridge?: { apiUrl?: string } };
  if (!config.bridge?.apiUrl) return undefined;

  return { apiUrl: config.bridge.apiUrl, apiKey: credentials.apiKey };
}

interface WorkerHeartbeatStatusWire {
  name: string;
  lastSeenAt: string;
  isUp: boolean;
}

interface WorkerStatusWire {
  isUp: boolean;
  workers: WorkerHeartbeatStatusWire[];
}

interface StoredFileWire {
  id: number;
  taskKey: string | null;
  direction: 'outbound' | 'result' | null;
}

interface JobWire {
  id: number;
  sourceFileId: number | null;
  resultFileId: number | null;
  model: string;
  status: string;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
}

// GET /api/v1/worker/jobs/:id — the list endpoint's fields plus the job's log.
// With ?logsFrom=N, `logs` holds only the characters after the first N.
interface JobDetailWire extends JobWire {
  logs: string;
  logsLength?: number;
}

// GET /api/v1/questions — QuestionCardSummary on the bridge side (sync's bridgeClient.ts has the same shape).
interface QuestionCardWire {
  taskKey: string;
  project: string | null;
  openCount: number;
  archived: boolean;
  questions: Array<{ id: number; text: string; resolved: boolean; jobId: number | null }>;
}

// Never carries the token value — ClaudeCredentialResponseDto on the
// bridge side doesn't either (IMPROVEMENTS_HARNESS.md 1.5).
interface ClaudeCredentialWire {
  id: number;
  name: string;
  createdAt: string;
}

// A thin, read-only client — deliberately not sync's own BridgeClient
// (which also handles upload/download/refresh-token rotation this never
// needs). If IMPROVEMENTS_TECH.md 2.1 (a shared bridge HTTP client) lands
// first, this should be rebuilt on top of it instead of duplicating a third
// fetch-with-timeout wrapper.
class BridgeLiveClient {
  constructor(private readonly config: BridgeLiveConfig) {}

  private async getJson<T>(urlPath: string): Promise<T> {
    const response = await fetch(`${this.config.apiUrl}${urlPath}`, {
      headers: { Authorization: `Bearer ${this.config.apiKey}` },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`${urlPath} failed (${response.status})`);
    }

    return (await response.json()) as T;
  }

  // POST /api/v1/worker/jobs/:id/retry — bridge reruns a finished job from its
  // stored source parcel as a NEW job. Its own error text (e.g. 409 "The
  // source parcel was already consumed") is passed through in the thrown message.
  async retryJob(id: number): Promise<{ id: number }> {
    const response = await fetch(`${this.config.apiUrl}/api/v1/worker/jobs/${id}/retry`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });

    if (!response.ok) {
      const text = await response.text();
      let message = text;
      try {
        const parsed = JSON.parse(text) as { message?: string | string[] };
        if (parsed.message) message = Array.isArray(parsed.message) ? parsed.message.join('; ') : parsed.message;
      } catch {
        // not JSON — keep the raw text
      }
      throw new Error(`bridge refused (${response.status}): ${message || 'no details'}`);
    }

    return (await response.json()) as { id: number };
  }

  getWorkerStatus(): Promise<WorkerStatusWire> {
    return this.getJson('/api/v1/worker/status');
  }

  listStorageFiles(): Promise<StoredFileWire[]> {
    return this.getJson('/api/v1/storage');
  }

  listJobs(): Promise<JobWire[]> {
    return this.getJson('/api/v1/worker/jobs');
  }

  // GET /api/v1/questions — the open questions blocked worker runs asked, one card per task.
  // The backend accepts the same personal API key here as on the rest of this client.
  listQuestions(archived: boolean): Promise<QuestionCardWire[]> {
    return this.getJson(`/api/v1/questions${archived ? '?archived=true' : ''}`);
  }

  listClaudeCredentials(): Promise<ClaudeCredentialWire[]> {
    return this.getJson('/api/v1/worker/claude-credentials');
  }

  // logsFrom=0 asks for the whole stored log (bridge caps it at 4M characters),
  // because a tail needs the lines at the end — ?logsFrom=N itself only skips
  // the first N characters, it does not return the last N.
  getJob(id: number, logsFrom?: number): Promise<JobDetailWire> {
    const query = logsFrom === undefined ? '' : `?logsFrom=${logsFrom}`;
    return this.getJson(`/api/v1/worker/jobs/${id}${query}`);
  }
}

export interface LiveWorkerInfo {
  isUp: boolean;
  workers: WorkerHeartbeatStatusWire[];
}

export interface LiveJobInfo {
  id: number;
  status: string;
  model: string;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface LiveTaskInfo {
  hasResultInStorage: boolean;
  job?: LiveJobInfo;
}

export interface LiveClaudeCredential {
  name: string;
  createdAt: string;
}

export interface LiveData {
  worker: LiveWorkerInfo;
  tasks: Map<string, LiveTaskInfo>;
  // IMPROVEMENTS_HARNESS.md 1.5 ("assistant resources"), VPN-half only:
  // just the configured Claude credentials, not VPN panel status — the VPN
  // endpoints (/api/v1/vpn/*) are deliberately JwtGuard-only (browser
  // session, not JwtOrApiKeyGuard), the same provisioning-credential
  // exposure reasoning as IMPROVEMENTS_TECH.md 1.4 — sync-cli's bridge API
  // key this file already uses for worker/storage/jobs has no business
  // reaching them, and widening that guard just for a status display isn't
  // a call to make here.
  claudeCredentials: LiveClaudeCredential[];
}

export type LiveStatusResult = { available: true; data: LiveData } | { available: false; reason: string };

// GET /storage lists every stored file for this account, addressed or not
// (manual Purge uploads have no taskKey/channel at all) — only the
// addressed ones are useful here, to join a Worker job's bare
// sourceFileId/resultFileId back to the "projectId:iid" task it belongs to.
// Mirrors the propagation WorkerService.setResult already does server-side
// (a result file inherits its source file's taskKey), so a job claimed
// against an addressed source file always resolves to a task key here too.
function buildLiveData(
  workerStatus: WorkerStatusWire,
  files: StoredFileWire[],
  jobs: JobWire[],
  claudeCredentials: ClaudeCredentialWire[],
): LiveData {
  const taskKeyByFileId = new Map<number, string>();
  const hasResultByTaskKey = new Map<string, boolean>();
  // Every addressed file's taskKey counts as "known to bridge," not just
  // ones with a result — otherwise a task that's only been pushed so far
  // (outbound file, no result yet) gets no entry at all here, and
  // deriveStatus can't tell "confirmed: no result yet" apart from "no live
  // data for this task."
  const knownTaskKeys = new Set<string>();

  for (const file of files) {
    if (!file.taskKey) continue;
    taskKeyByFileId.set(file.id, file.taskKey);
    knownTaskKeys.add(file.taskKey);
    if (file.direction === 'result') hasResultByTaskKey.set(file.taskKey, true);
  }

  const latestJobByTaskKey = new Map<string, JobWire>();
  for (const job of jobs) {
    const taskKey = (job.sourceFileId !== null ? taskKeyByFileId.get(job.sourceFileId) : undefined) ?? (job.resultFileId !== null ? taskKeyByFileId.get(job.resultFileId) : undefined);
    if (!taskKey) continue;

    const existing = latestJobByTaskKey.get(taskKey);
    if (!existing || Date.parse(job.createdAt) > Date.parse(existing.createdAt)) {
      latestJobByTaskKey.set(taskKey, job);
    }
  }

  const tasks = new Map<string, LiveTaskInfo>();
  const taskKeys = new Set([...knownTaskKeys, ...latestJobByTaskKey.keys()]);
  for (const taskKey of taskKeys) {
    const job = latestJobByTaskKey.get(taskKey);
    tasks.set(taskKey, {
      hasResultInStorage: hasResultByTaskKey.get(taskKey) ?? false,
      ...(job
        ? {
            job: {
              id: job.id,
              status: job.status,
              model: job.model,
              errorMessage: job.errorMessage,
              createdAt: job.createdAt,
              finishedAt: job.finishedAt,
            },
          }
        : {}),
    });
  }

  return {
    worker: workerStatus,
    tasks,
    claudeCredentials: claudeCredentials.map((credential) => ({ name: credential.name, createdAt: credential.createdAt })),
  };
}

// Never throws — a live check failing (no credentials, bridge unreachable,
// an expired API key) just means the caller falls back to the existing
// offline report, same "errors as data" convention collect.ts already uses
// for a malformed state file.
export async function fetchLiveStatus(
  paths: BridgeLiveConfigPaths = DEFAULT_BRIDGE_LIVE_CONFIG_PATHS,
): Promise<LiveStatusResult> {
  const config = loadBridgeLiveConfig(paths);
  if (!config) {
    return {
      available: false,
      reason:
        'no bridge API key configured for sync-cli — run "sync-cli login-api-key <key>" once (see sync/README.md)',
    };
  }

  const client = new BridgeLiveClient(config);

  try {
    const [workerStatus, files, jobs, claudeCredentials] = await Promise.all([
      client.getWorkerStatus(),
      client.listStorageFiles(),
      client.listJobs(),
      client.listClaudeCredentials(),
    ]);

    return { available: true, data: buildLiveData(workerStatus, files, jobs, claudeCredentials) };
  } catch (error) {
    return { available: false, reason: `bridge live check failed: ${(error as Error).message}` };
  }
}

// Re-runs a finished worker job from its stored parcel. Throws with bridge's
// own message on failure; the caller (actions.ts) turns that into output.
export async function retryWorkerJob(
  id: number,
  paths: BridgeLiveConfigPaths = DEFAULT_BRIDGE_LIVE_CONFIG_PATHS,
): Promise<{ id: number }> {
  const config = loadBridgeLiveConfig(paths);
  if (!config) {
    throw new Error('no bridge API key configured for sync-cli — run "sync-cli login-api-key <key>" once (see sync/README.md)');
  }
  return new BridgeLiveClient(config).retryJob(id);
}

export const DEFAULT_JOB_LOG_LINES = 80;
export const MAX_JOB_LOG_LINES = 400;
const TASK_KEY_PATTERN = /^\d+:\d+$/;

export interface JobLog {
  id: number;
  model: string;
  status: string;
  errorMessage: string | null;
  finishedAt: string | null;
  // The log's full line count (as stored), and how many of them `tail` holds.
  totalLines: number;
  shownLines: number;
  tail: string;
}

export type JobLogResult = { available: true; job: JobLog } | { available: false; reason: string };

// Clamps to 1..MAX_JOB_LOG_LINES; anything missing or not a number gets the default.
export function clampJobLogLines(lines: number | undefined): number {
  if (lines === undefined || !Number.isFinite(lines)) return DEFAULT_JOB_LOG_LINES;
  return Math.min(MAX_JOB_LOG_LINES, Math.max(1, Math.floor(lines)));
}

// The last `lines` lines of a log. A trailing newline ends the last line rather than starting an empty one.
export function tailLines(logs: string, lines: number): { tail: string; totalLines: number; shownLines: number } {
  const body = logs.endsWith('\n') ? logs.slice(0, -1) : logs;
  const all = logs === '' ? [] : body.split('\n');
  const shown = all.slice(-lines);
  return { tail: shown.join('\n'), totalLines: all.length, shownLines: shown.length };
}

// The task's latest worker job (the same one --rerun and the list view use),
// with the last lines of its log. Never throws — a missing key, no job, no
// API key or an unreachable bridge comes back as { available: false, reason }.
export async function fetchJobLog(
  key: string,
  options: { lines?: number; paths?: BridgeLiveConfigPaths } = {},
): Promise<JobLogResult> {
  const paths = options.paths ?? DEFAULT_BRIDGE_LIVE_CONFIG_PATHS;
  if (!TASK_KEY_PATTERN.test(key)) {
    return { available: false, reason: `Invalid task key "${key}" — expected "projectId:iid"` };
  }

  const live = await fetchLiveStatus(paths);
  if (!live.available) return { available: false, reason: live.reason };

  const latest = live.data.tasks.get(key)?.job;
  if (!latest) return { available: false, reason: `no worker job for ${key}` };

  const config = loadBridgeLiveConfig(paths);
  if (!config) return { available: false, reason: 'no bridge API key configured for sync-cli' };

  const lines = clampJobLogLines(options.lines);
  try {
    // Only the log comes from the detail call; status/model/error/finish time are the
    // same fields fetchLiveStatus already read for this job.
    const detail = await new BridgeLiveClient(config).getJob(latest.id, 0);
    const { tail, totalLines, shownLines } = tailLines(detail.logs ?? '', lines);
    return {
      available: true,
      job: {
        id: latest.id,
        model: latest.model,
        status: latest.status,
        errorMessage: latest.errorMessage,
        finishedAt: latest.finishedAt,
        totalLines,
        shownLines,
        tail,
      },
    };
  } catch (error) {
    return { available: false, reason: `bridge job lookup failed: ${(error as Error).message}` };
  }
}

// Plain text for pipe-status --job-log and pipe-mcp's job_log tool.
export function formatJobLog(key: string, job: JobLog): string {
  const header = `Worker job #${job.id} for ${key} — ${job.model}, ${job.status}${job.finishedAt ? `, finished ${job.finishedAt}` : ', not finished'}`;
  const lines = [header];
  if (job.errorMessage) lines.push(`Error: ${job.errorMessage}`);
  if (job.totalLines === 0) {
    lines.push('Log: (empty)');
  } else {
    lines.push(`Log: last ${job.shownLines} of ${job.totalLines} line${job.totalLines === 1 ? '' : 's'}`);
    lines.push(job.tail);
  }
  return lines.join('\n');
}

// pipe-status --jobs and pipe-mcp's jobs tool — the account's recent worker
// jobs, not one task's latest (fetchJobLog). Same limits as sync-cli jobs.
export const JOB_STATUSES = ['queued', 'claimed', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type JobStatusName = (typeof JOB_STATUSES)[number];
export const DEFAULT_RECENT_JOBS_LIMIT = 20;
export const MAX_RECENT_JOBS_LIMIT = 200;
const JOB_ERROR_MAX = 120;

export interface RecentJob {
  id: number;
  status: string;
  model: string;
  errorMessage: string | null;
  createdAt: string;
  // "projectId:iid" from the job's source file (or its result file), or null for a job bridge can't tie to a task.
  taskKey: string | null;
}

const NO_BRIDGE_KEY_REASON =
  'no bridge API key configured for sync-cli — run "sync-cli login-api-key <key>" once (see sync/README.md)';

export type RecentJobsResult = { available: true; jobs: RecentJob[] } | { available: false; reason: string };

// Clamps to 1..MAX_RECENT_JOBS_LIMIT; anything missing or not a number gets the default.
export function clampRecentJobsLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_RECENT_JOBS_LIMIT;
  return Math.min(MAX_RECENT_JOBS_LIMIT, Math.max(1, Math.floor(limit)));
}

// Newest first (ties by id), filtered by status before the limit is applied, so
// { status: 'failed', limit: 1 } is the newest failed job. Never throws.
export async function fetchRecentJobs(
  options: { status?: JobStatusName; limit?: number; paths?: BridgeLiveConfigPaths } = {},
): Promise<RecentJobsResult> {
  const config = loadBridgeLiveConfig(options.paths ?? DEFAULT_BRIDGE_LIVE_CONFIG_PATHS);
  if (!config) return { available: false, reason: NO_BRIDGE_KEY_REASON };

  const client = new BridgeLiveClient(config);
  try {
    const [files, jobs] = await Promise.all([client.listStorageFiles(), client.listJobs()]);
    const taskKeyByFileId = new Map<number, string>();
    for (const file of files) {
      if (file.taskKey) taskKeyByFileId.set(file.id, file.taskKey);
    }

    const limit = clampRecentJobsLimit(options.limit);
    const recent = jobs
      .filter((job) => options.status === undefined || job.status === options.status)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id)
      .slice(0, limit)
      .map(
        (job): RecentJob => ({
          id: job.id,
          status: job.status,
          model: job.model,
          errorMessage: job.errorMessage,
          createdAt: job.createdAt,
          taskKey:
            (job.sourceFileId !== null ? taskKeyByFileId.get(job.sourceFileId) : undefined) ??
            (job.resultFileId !== null ? taskKeyByFileId.get(job.resultFileId) : undefined) ??
            null,
        }),
      );
    return { available: true, jobs: recent };
  } catch (error) {
    return { available: false, reason: `bridge jobs check failed: ${(error as Error).message}` };
  }
}

export interface OpenQuestionCard {
  taskKey: string;
  archived: boolean;
  openCount: number;
  // Only the unresolved questions of the card, in bridge's order.
  open: Array<{ id: number; jobId: number | null; text: string }>;
}

export type OpenQuestionsResult = { available: true; cards: OpenQuestionCard[] } | { available: false; reason: string };

const QUESTION_TEXT_MAX = 160;

// First non-blank line of a question, cut to QUESTION_TEXT_MAX characters.
function firstQuestionLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
  return line.length > QUESTION_TEXT_MAX ? `${line.slice(0, QUESTION_TEXT_MAX - 1)}…` : line;
}

// The open questions worker runs asked, from bridge's Questions module. `all` also
// includes archived cards. Never throws, like fetchRecentJobs.
export async function fetchOpenQuestions(
  options: { all?: boolean; paths?: BridgeLiveConfigPaths } = {},
): Promise<OpenQuestionsResult> {
  const config = loadBridgeLiveConfig(options.paths ?? DEFAULT_BRIDGE_LIVE_CONFIG_PATHS);
  if (!config) return { available: false, reason: NO_BRIDGE_KEY_REASON };

  const client = new BridgeLiveClient(config);
  try {
    const cards = await client.listQuestions(false);
    if (options.all) cards.push(...(await client.listQuestions(true)));
    return {
      available: true,
      cards: cards.map((card) => ({
        taskKey: card.taskKey,
        archived: card.archived,
        openCount: card.openCount,
        open: card.questions
          .filter((q) => !q.resolved)
          .map((q) => ({ id: q.id, jobId: q.jobId, text: q.text })),
      })),
    };
  } catch (error) {
    return { available: false, reason: `bridge questions check failed: ${(error as Error).message}` };
  }
}

// Plain text for pipe-status --questions and pipe-mcp's questions tool: one line per card
// ("taskKey (N open)"), then one line per unresolved question, first line of its text only.
export function formatOpenQuestions(cards: OpenQuestionCard[]): string {
  if (cards.length === 0) return 'No open questions.';
  return cards
    .map((card) => {
      const lines = [`${card.taskKey}  (${card.openCount} open${card.archived ? ', archived' : ''})`];
      for (const q of card.open) {
        lines.push(`  #${q.id} [job #${q.jobId ?? '-'}] ${firstQuestionLine(q.text)}`);
      }
      return lines.join('\n');
    })
    .join('\n\n');
}

function formatJobAge(createdAt: string, now: number): string {
  const seconds = Math.floor((now - Date.parse(createdAt)) / 1000);
  if (Number.isNaN(seconds)) return '?';
  if (seconds < 60) return `${Math.max(0, seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

// The first non-blank line of an error, cut to JOB_ERROR_MAX characters.
function firstErrorLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
  return line.length > JOB_ERROR_MAX ? `${line.slice(0, JOB_ERROR_MAX - 1)}…` : line;
}

// Plain text for pipe-status --jobs and pipe-mcp's jobs tool: one aligned row per job
// (#id, status, model, task key or "-", age), and the first error line under each failed job.
export function formatRecentJobs(jobs: RecentJob[], now: number = Date.now(), status?: string): string {
  if (jobs.length === 0) return status ? `No worker jobs with status ${status}.` : 'No worker jobs found.';

  const rows = jobs.map((job) => [`#${job.id}`, job.status, job.model || '-', job.taskKey ?? '-', formatJobAge(job.createdAt, now)]);
  const widths = [0, 1, 2, 3, 4].map((i) => Math.max(...rows.map((row) => row[i].length)));
  const lines: string[] = [];
  jobs.forEach((job, index) => {
    lines.push(rows[index].map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd());
    if (job.status === 'failed' && job.errorMessage) {
      const first = firstErrorLine(job.errorMessage);
      if (first) lines.push(`    ${first}`);
    }
  });
  return lines.join('\n');
}
