import { readFileSync } from 'node:fs';

import { formatLeakFindings, scanForLeaks } from '@pipe/protocol';
import { notify } from '@pipe/protocol/notify';

import { BridgeClient, BridgeHttpError } from '../bridgeClient.js';
import { findProject, loadConfig, projectExclude, projectInclude } from '../config.js';
import { loadCredentialsOrEmpty } from '../credentials.js';
import { logFilePreview } from '../dryRunPreview.js';
import { loadOptionalDictionary, remoteTransform } from '../dictionary.js';
import { encryptBuffer } from '../encryption.js';
import { getCurrentBranch } from '../gitStatus.js';
import { getIssue, getIssueImages, listIssueNotes, type GitlabIssue, type GitlabNote } from '../gitlabClient.js';
import { buildIssueArchive } from '../issuePack.js';
import { resolveFromRoot } from '../paths.js';
import { readAndTransform } from '../pack.js';
import type { ProjectConfig, SyncConfig } from '../types.js';
import { walkProjectFiles } from '../walk.js';
import { log } from '../log.js';

import { followJob } from './followJob.js';
import { tryPullOnce } from './pullIssue.js';

// Russian plural: 1 изображение, 2-4 изображения, 5+/11-14 изображений.
function pluralizeImages(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'изображение';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'изображения';
  return 'изображений';
}

// Matches reports' subscription/handler.ts parcelName(): `${projectId}-${iid}.subscription.zip[.enc]`.
export function issueParcelName(projectId: string, iid: string, encrypted: boolean): string {
  return `${projectId}-${iid}.subscription.zip${encrypted ? '.enc' : ''}`;
}

export interface PushedIssueParcel {
  filename: string;
  fileCount: number;
  storedId: number;
  storedSize: number;
  encrypted: boolean;
  // Set when `run` was requested: the worker job queued for this parcel.
  job?: {
    id: number;
    status: string;
    model: string;
    withHistory?: boolean;
    contextId?: number;
    timeoutSec?: number;
    startAt?: Date;
    fallbackModels?: string[];
    reviewModel?: string;
    reviewMaxRounds?: number;
    notifyOnFinish?: boolean;
  };
}

export const RUN_MODELS = ['sonnet', 'opus', 'haiku', 'gpt', 'deepseek', 'qwen'] as const;

// --fallback: comma-separated spare models; bridge re-queues on the next one when the provider refuses or runs out.
export const MAX_FALLBACK_MODELS = 3;
export function parseFallback(raw: string, run: string): string[] {
  const models = raw.split(',').map((m) => m.trim());
  if (models.some((m) => m === '')) {
    throw new Error(`--fallback expects comma-separated model names, got "${raw}".`);
  }
  for (const m of models) {
    if (!(RUN_MODELS as readonly string[]).includes(m)) {
      throw new Error(`--fallback: unknown model "${m}" — expected one of ${RUN_MODELS.join('|')}.`);
    }
    if (m === run) throw new Error(`--fallback: "${m}" is already the main model (--run).`);
  }
  if (new Set(models).size !== models.length) throw new Error(`--fallback: a model is listed twice in "${raw}".`);
  if (models.length > MAX_FALLBACK_MODELS) {
    throw new Error(`--fallback: at most ${MAX_FALLBACK_MODELS} spare models, got ${models.length}.`);
  }
  return models;
}

// --review: one named model checks the main model's result (bridge's reviewModel); it must be another model than --run,
// as bridge requires. `custom` needs a stored credential id, so it stays on the Worker page.
export function parseReview(raw: string, run: string): string {
  if (!(RUN_MODELS as readonly string[]).includes(raw)) {
    throw new Error(`--review: unknown model "${raw}" — expected one of ${RUN_MODELS.join('|')}.`);
  }
  if (raw === run) throw new Error(`--review: "${raw}" is already the main model (--run); the reviewer must be another model.`);
  return raw;
}

// --review-rounds: how many times the main model may redo the work after the reviewer's remarks (bridge: 0–3).
export const MAX_REVIEW_ROUNDS = 3;
export function parseReviewRounds(raw: string): number {
  if (!/^[0-9]+$/.test(raw) || Number(raw) > MAX_REVIEW_ROUNDS) {
    throw new Error(`--review-rounds expects a whole number from 0 to ${MAX_REVIEW_ROUNDS}, got "${raw}".`);
  }
  return Number(raw);
}

// --timeout is in minutes; bridge takes seconds and accepts 300–14400, i.e. 5–240 minutes.
export const TIMEOUT_MIN_MINUTES = 5;
export const TIMEOUT_MAX_MINUTES = 240;

// bridge takes notBefore only in the future and at most 7 days ahead (create-job.dto.ts).
export const START_AT_MAX_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;

const START_AT_FORMS = 'HH:MM (next occurrence, local time), +<n>h or +<n>m (up to 7 days ahead)';

// --at: when the queued job may start. `HH:MM` is the next occurrence of that local time (today if still ahead, else tomorrow);
// `+<n>h` / `+<n>m` is that far from `now`. Anything else, a moment not in the future, or more than 7 days ahead is refused.
export function parseStartAt(value: string, now: Date): Date {
  const clock = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(value);
  let startAt: Date;
  if (clock) {
    startAt = new Date(now.getTime());
    startAt.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    if (startAt.getTime() <= now.getTime()) startAt.setDate(startAt.getDate() + 1);
  } else {
    const relative = /^\+([0-9]+)([hm])$/.exec(value);
    if (!relative) {
      throw new Error(`--at expects ${START_AT_FORMS}, got "${value}".`);
    }
    const unitMs = relative[2] === 'h' ? 60 * 60 * 1000 : 60 * 1000;
    startAt = new Date(now.getTime() + Number(relative[1]) * unitMs);
  }
  if (startAt.getTime() <= now.getTime() || startAt.getTime() > now.getTime() + START_AT_MAX_AHEAD_MS) {
    throw new Error(`--at must be in the future and at most 7 days ahead (${START_AT_FORMS}), got "${value}".`);
  }
  return startAt;
}

// Local wall-clock time for a message: HH:MM, with the date added when it is not today.
export function formatStartAt(startAt: Date, now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const hm = `${pad(startAt.getHours())}:${pad(startAt.getMinutes())}`;
  const sameDay =
    startAt.getFullYear() === now.getFullYear() &&
    startAt.getMonth() === now.getMonth() &&
    startAt.getDate() === now.getDate();
  return sameDay ? hm : `${pad(startAt.getDate())}.${pad(startAt.getMonth() + 1)} ${hm}`;
}

// Fails before anything is uploaded: --with-history, --notify, --wait, --at or --timeout without --run, a bad --wait, --at or --timeout, unknown model, --dry-run, or an encrypting project (worker holds no private key).
export function assertRunOptions(
  project: ProjectConfig,
  options: {
    run?: string;
    dryRun?: boolean;
    withHistory?: boolean;
    notify?: boolean;
    wait?: string;
    context?: string;
    timeout?: string;
    at?: string;
    fallback?: string;
    review?: string;
    reviewRounds?: string;
  },
): void {
  if (options.fallback !== undefined) {
    if (options.run === undefined) {
      throw new Error('--fallback only applies to a queued job: add --run <model>.');
    }
    parseFallback(options.fallback, options.run);
  }
  if (options.reviewRounds !== undefined && options.review === undefined) {
    throw new Error('--review-rounds only applies together with --review <model>.');
  }
  if (options.review !== undefined) {
    if (options.run === undefined) {
      throw new Error('--review only applies to a queued job: add --run <model>.');
    }
    parseReview(options.review, options.run);
  }
  if (options.reviewRounds !== undefined) parseReviewRounds(options.reviewRounds);
  if (options.context !== undefined) {
    if (options.run === undefined) {
      throw new Error('--context only applies to a queued job: add --run <model>.');
    }
    if (!/^[1-9][0-9]*$/.test(options.context) || !Number.isSafeInteger(Number(options.context))) {
      throw new Error(`--context expects a positive integer context id, got "${options.context}".`);
    }
  }
  if (options.withHistory && options.run === undefined) {
    throw new Error('--with-history only applies to a queued job: add --run <model>.');
  }
  if (options.notify && options.run === undefined) {
    throw new Error('--notify only applies to a queued job: add --run <model>.');
  }
  if (options.timeout !== undefined) {
    if (options.run === undefined) {
      throw new Error('--timeout only applies to a queued job: add --run <model>.');
    }
    const minutes = Number(options.timeout);
    if (
      !/^[1-9][0-9]*$/.test(options.timeout) ||
      minutes < TIMEOUT_MIN_MINUTES ||
      minutes > TIMEOUT_MAX_MINUTES
    ) {
      throw new Error(
        `--timeout expects a whole number of minutes from ${TIMEOUT_MIN_MINUTES} to ${TIMEOUT_MAX_MINUTES}, got "${options.timeout}".`,
      );
    }
  }
  if (options.wait !== undefined) {
    if (options.run === undefined) {
      throw new Error('--wait only applies to a queued job: add --run <model>.');
    }
    const seconds = Number(options.wait);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new Error(`--wait expects a positive number of seconds, got "${options.wait}".`);
    }
  }
  if (options.at !== undefined) {
    if (options.run === undefined) {
      throw new Error('--at only applies to a queued job: add --run <model>.');
    }
    if (options.wait !== undefined) {
      throw new Error('--at cannot be combined with --wait: following a job that starts hours later would just sit polling.');
    }
    parseStartAt(options.at, new Date());
  }
  if (options.run === undefined) return;
  if (!(RUN_MODELS as readonly string[]).includes(options.run)) {
    throw new Error(`--run: unknown model "${options.run}" — expected one of ${RUN_MODELS.join('|')}.`);
  }
  if (options.dryRun) {
    throw new Error('--run cannot be combined with --dry-run: a dry run uploads nothing to run.');
  }
  if (project.publicKeyPath) {
    throw new Error(
      `--run: project "${project.name}" encrypts parcels (publicKeyPath is set) and the worker cannot open them.`,
    );
  }
}

// The reusable core of push-issue: anonymize, scan for leaks, pack, encrypt
// (if configured), upload. Used both by the human-driven pushIssueCommand
// below (one issue, current git branch) and by gitlab-worker (one issue per
// loop iteration, a synthetic branch name — see commands/gitlabWorker.ts).
// Returns null when there's nothing to send (no files matched the project's
// include/exclude patterns, same early-out the CLI command always had) or
// under dryRun, which prints a preview and stops before anything is uploaded.
export async function buildAndUploadIssueParcel(
  project: ProjectConfig,
  config: SyncConfig,
  issue: GitlabIssue,
  branch: string,
  gitlabToken: string,
  options: { strict?: boolean; dryRun?: boolean; note?: string; run?: string; withHistory?: boolean; notify?: boolean; wait?: string; context?: string; timeout?: string; at?: string; fallback?: string; review?: string; reviewRounds?: string } = {},
): Promise<PushedIssueParcel | null> {
  assertRunOptions(project, options);
  const dictionary = loadOptionalDictionary(project.dictionary);

  const relPaths = await walkProjectFiles(project.path, projectInclude(project), projectExclude(project));
  if (relPaths.length === 0) {
    log.info(`No files matched include/exclude patterns under ${project.path}.`);
    return null;
  }

  const transform = remoteTransform(dictionary);
  const files = readAndTransform(project.path, relPaths, transform);
  const issueTitle = transform(issue.title);
  const issueDescription = transform(issue.description ?? '');

  // The issue's comments travel with it, as in reports' subscription/push.ts: a clarification or a screenshot in a
  // comment is often the part of the task that matters. A failed notes request costs only the comments, not the push.
  let notes: GitlabNote[] = [];
  if (config.gitlab?.apiUrl) {
    try {
      notes = await listIssueNotes(config.gitlab.apiUrl, gitlabToken, issue.project_id, issue.iid);
    } catch (error) {
      log.warn(`Could not fetch the comments of issue #${issue.iid} — pushing without them:`, error);
    }
  }
  const issueComments = notes.map((note) => ({
    author: transform(note.author?.name || note.author?.username || ''),
    createdAt: note.created_at,
    body: transform(note.body),
  }));
  const gitlabCommentCount = issueComments.length;
  // A private operator instruction: lives only in the parcel (never posted to GitLab), goes last so it wins.
  const noteText = options.note?.trim() ?? '';
  const hasNote = noteText.length > 0;
  if (hasNote) {
    issueComments.push({
      author: 'operator note (sync-cli)',
      createdAt: new Date().toISOString(),
      body: transform(noteText),
    });
  }

  // Image refs come from the real markdown, not the anonymized one — a substitution could alter an /uploads/... path.
  const images = config.gitlab?.apiUrl
    ? await getIssueImages(
        config.gitlab.apiUrl,
        gitlabToken,
        [issue.description ?? '', ...notes.map((note) => note.body)].join('\n\n'),
        issue.project_id,
      )
    : [];

  // Images never go through scanForLeaks — it operates on text content, not
  // image bytes/EXIF — so this is the only signal the operator gets that
  // they weren't checked at all, regardless of --strict.
  if (images.length > 0) {
    log.warn(`${images.length} ${pluralizeImages(images.length)} не проверялись на утечки.`);
  }

  const leaks = scanForLeaks([
    ...files.map((f) => ({ source: f.relPath, content: f.content })),
    { source: 'issue title', content: issueTitle },
    { source: 'issue description', content: issueDescription },
    ...issueComments.map((comment, index) => ({
      source: index < gitlabCommentCount ? `issue comment ${index + 1}` : 'operator note',
      content: comment.body,
    })),
  ]);
  if (leaks.length > 0) {
    log.warn(formatLeakFindings(leaks));

    if (options.strict) {
      throw new Error(
        `--strict: ${leaks.length} possible leak(s) found — aborting push. Re-run without --strict to push anyway.`,
      );
    }
  }

  const shouldEncrypt = Boolean(project.publicKeyPath);
  const filename = issueParcelName(String(issue.project_id), String(issue.iid), shouldEncrypt);

  if (options.dryRun) {
    log.info(`Dry run for issue #${issue.iid} (project ${issue.project_id}) — nothing will be uploaded.`);
    log.info(`Files: ${files.length}`);
    log.info(`Comments: ${gitlabCommentCount}`);
    log.info(`Images: ${images.length}`);
    if (hasNote) log.info(`Note: yes (${noteText.length} chars)`);
    log.info(`Parcel: ${filename}`);
    log.info(shouldEncrypt ? 'Encrypted: yes' : 'Encrypted: no');
    logFilePreview(files, leaks.length);
    return null;
  }

  const archive = buildIssueArchive(
    files,
    {
      issueId: String(issue.id),
      issueIid: String(issue.iid),
      issueTitle,
      issueDescription,
      ...(issueComments.length > 0 ? { issueComments } : {}),
      projectId: issue.project_id,
      branch,
      createdAt: new Date().toISOString(),
    },
    images,
  );

  const buffer = shouldEncrypt
    ? encryptBuffer(archive, readFileSync(resolveFromRoot(project.publicKeyPath!), 'utf-8'))
    : archive;

  const client = new BridgeClient(config.bridge.apiUrl);
  const stored = await client.upload(filename, buffer, {
    channel: 'issue',
    taskKey: `${issue.project_id}:${issue.iid}`,
    direction: 'outbound',
  });

  const timeoutSec = options.timeout !== undefined ? Number(options.timeout) * 60 : undefined;
  const startAt = options.at !== undefined ? parseStartAt(options.at, new Date()) : undefined;
  const fallbackModels = options.fallback !== undefined && options.run ? parseFallback(options.fallback, options.run) : undefined;
  const reviewModel = options.review !== undefined && options.run ? parseReview(options.review, options.run) : undefined;
  const reviewMaxRounds = options.reviewRounds !== undefined ? parseReviewRounds(options.reviewRounds) : undefined;
  const job = options.run
    ? {
        ...(await createJobOrCleanUp(client, stored.id, options.run, {
          ...(options.withHistory ? { includeHistory: true } : {}),
          ...(options.context !== undefined ? { contextId: Number(options.context) } : {}),
          ...(timeoutSec !== undefined ? { timeoutSec } : {}),
          ...(startAt !== undefined ? { notBefore: startAt } : {}),
          ...(fallbackModels ? { fallbackModels } : {}),
          ...(reviewModel ? { reviewModel } : {}),
          ...(reviewMaxRounds !== undefined ? { reviewMaxRounds } : {}),
          ...(options.notify ? { notifyOnFinish: true } : {}),
        })),
        model: options.run,
        ...(options.context !== undefined ? { contextId: Number(options.context) } : {}),
        ...(options.withHistory ? { withHistory: true } : {}),
        ...(timeoutSec !== undefined ? { timeoutSec } : {}),
        ...(startAt !== undefined ? { startAt } : {}),
        ...(fallbackModels ? { fallbackModels } : {}),
        ...(reviewModel ? { reviewModel } : {}),
        ...(reviewMaxRounds !== undefined ? { reviewMaxRounds } : {}),
        ...(options.notify ? { notifyOnFinish: true } : {}),
      }
    : undefined;

  return {
    filename,
    fileCount: files.length,
    storedId: stored.id,
    storedSize: stored.size,
    encrypted: shouldEncrypt,
    ...(job ? { job } : {}),
  };
}

// createJob after a successful upload. If bridge refused (an error status) no job exists, so the just-uploaded parcel is
// removed — otherwise it would sit in Storage as an orphan that auto-start may run with the wrong model, and a re-run
// would upload a second one. On a timeout / network error the job may exist, so the parcel stays.
async function createJobOrCleanUp(
  client: BridgeClient,
  parcelId: number,
  model: string,
  jobOptions: Parameters<BridgeClient['createJob']>[2],
): Promise<{ id: number; status: string }> {
  try {
    return await client.createJob(parcelId, model, jobOptions);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof BridgeHttpError) {
      let hint: string;
      try {
        await client.delete(parcelId);
        hint = `the uploaded parcel #${parcelId} was removed`;
      } catch {
        hint = `parcel #${parcelId} is still on bridge — delete it on the Storage page`;
      }
      throw new Error(`${message}; ${hint}`, { cause: error });
    }
    throw new Error(`${message}; the job may exist — check sync-cli jobs before re-running (parcel #${parcelId} was kept)`, {
      cause: error,
    });
  }
}

export async function pushIssueCommand(
  name: string,
  projectId: string,
  iid: string,
  options: {
    strict?: boolean;
    dryRun?: boolean;
    note?: string;
    run?: string;
    withHistory?: boolean;
    notify?: boolean;
    wait?: string;
    context?: string;
    timeout?: string;
    at?: string;
    fallback?: string;
    review?: string;
    reviewRounds?: string;
  } = {},
): Promise<void> {
  const config = loadConfig();
  const project = findProject(config, name);
  assertRunOptions(project, options);

  if (!config.gitlab?.apiUrl) {
    throw new Error(
      'GitLab is not configured — add "gitlab": { "apiUrl": "https://<host>/api/v4" } to sync.config.json.',
    );
  }

  const { gitlabToken } = loadCredentialsOrEmpty();
  if (!gitlabToken) {
    throw new Error('Not logged in to GitLab. Run "sync-cli login-gitlab <token>" first.');
  }

  const issue = await getIssue(config.gitlab.apiUrl, gitlabToken, projectId, iid);
  const branch = getCurrentBranch(project.path);

  const result = await buildAndUploadIssueParcel(project, config, issue, branch, gitlabToken, options);
  if (!result) return;

  log.info(
    `Pushed issue #${iid} (project ${projectId}) as "${result.filename}" (${result.fileCount} files, ` +
      `${result.storedSize} bytes, storage id ${result.storedId}, branch "${branch}"` +
      `${result.encrypted ? ', encrypted' : ''}).`,
  );
  if (result.job) {
    log.info(
      `Queued worker job #${result.job.id} (${result.job.model}${result.job.fallbackModels?.length ? ` → ${result.job.fallbackModels.join(' → ')}` : ''}${result.job.reviewModel ? `, review ${result.job.reviewModel}${result.job.reviewMaxRounds !== undefined ? ` ×${result.job.reviewMaxRounds}` : ''}` : ''}${result.job.withHistory ? ', with history' : ''}${result.job.notifyOnFinish ? ', Telegram message when it ends' : ''}${result.job.contextId !== undefined ? `, context #${result.job.contextId}` : ''}${result.job.timeoutSec !== undefined ? `, time limit ${result.job.timeoutSec / 60} min` : ''}${result.job.startAt !== undefined ? `, starts after ${formatStartAt(result.job.startAt, new Date())}` : ''}) — pull the result with: ` +
        `sync-cli pull-issue ${name} ${projectId} ${iid}; stop it with: sync-cli cancel-job ${result.job.id}`,
    );

    if (options.wait !== undefined) {
      const intervalSec = Number(options.wait);
      const client = new BridgeClient(config.bridge.apiUrl);

      log.info(`Following job #${result.job.id} every ${intervalSec}s; the result is pulled when it succeeds. Ctrl+C to stop.`);
      await followJob(result.job.id, intervalSec, {
        getJob: (id, logsFrom) => client.getJob(id, logsFrom),
        findRetry: async (failed) => {
          if (failed.sourceFileId == null) return null;
          const base = failed.updatedAt ? Date.parse(failed.updatedAt) : Date.now();
          const since = new Date((Number.isNaN(base) ? Date.now() : base) - 60_000);
          const jobs = await client.listJobsUpdatedAfter(since);
          const newer = jobs.filter((j) => j.sourceFileId === failed.sourceFileId && j.id > failed.id);
          return newer.length > 0 ? Math.max(...newer.map((j) => j.id)) : null;
        },
        pullOnce: () => tryPullOnce(name, projectId, iid, {}),
        onPulled: () =>
          notify('Result ready', `Issue #${iid} (project ${projectId}) pulled into ${project.path}.`),
      });
    }
  }
}
