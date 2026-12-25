import { CODEX_MODELS_SQL, runsOnCodex } from './codex-models';
import type { WorkerCapability } from './capabilities';
import { freeCodexSql } from './codex-credentials.service';
import { AVOID_WORKER_MS } from './infra-failure';
import type { JobModel } from './entities/job.entity';
import type { Worker } from './entities/worker.entity';

// The one place that says which managed worker may take a job: switched on, taking jobs (not «chat only»), model allowed by `models` (null = any),
// the required capability present. The pin itself is checked by the caller (create/retry) or in SQL (claim).
export type WorkerEligibilityTarget = Pick<
  Worker,
  'name' | 'enabled' | 'models' | 'capabilities'
> &
  Partial<Pick<Worker, 'id' | 'version' | 'jobsEnabled'>>;

// The first worker release that knows the 'custom' model. Older ones would take such a job and fail it as an unknown model,
// so they are simply not given one. A worker reports its version on every settings fetch, so an upgrade is noticed within a poll.
export const MIN_CUSTOM_WORKER_VERSION = '0.2.0';

function versionParts(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());

  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

// The first worker release that runs Codex (the CLI in its image, the lease handed back when a run ends).
export const MIN_CODEX_WORKER_VERSION = '0.3.0';

export function workerSupportsCodex(
  version: string | null | undefined,
): boolean {
  return versionAtLeast(version, MIN_CODEX_WORKER_VERSION);
}

export function workerSupportsCustom(
  version: string | null | undefined,
): boolean {
  return versionAtLeast(version, MIN_CUSTOM_WORKER_VERSION);
}

function versionAtLeast(
  version: string | null | undefined,
  minimum: string,
): boolean {
  const have = version ? versionParts(version) : null;
  const need = versionParts(minimum);

  if (!have || !need) return false;

  for (let i = 0; i < 3; i++) {
    if (have[i] !== need[i]) return have[i] > need[i];
  }

  return true;
}

export function whyWorkerCannotRun(
  worker: WorkerEligibilityTarget,
  job: {
    model: JobModel;
    requiredCapability?: WorkerCapability | null;
    // For a custom job: the workers the key is limited to (null/absent = any).
    allowedWorkerIds?: number[] | null;
  },
): string | null {
  if (!worker.enabled) {
    return `Worker "${worker.name}" is paused`;
  }
  if (worker.jobsEnabled === false) {
    return `Worker "${worker.name}" takes chat only — jobs are switched off on the Worker page`;
  }
  if (worker.models !== null && !worker.models.includes(job.model)) {
    return `Worker "${worker.name}" is not set up to run ${job.model}`;
  }
  if (runsOnCodex(job.model) && !workerSupportsCodex(worker.version)) {
    return `Worker "${worker.name}" runs an old version (${worker.version ?? 'unknown'}) that cannot run Codex — update it`;
  }
  if (job.model === 'custom') {
    if (!workerSupportsCustom(worker.version)) {
      return `Worker "${worker.name}" runs an old version (${worker.version ?? 'unknown'}) that does not know custom models — update it`;
    }
    if (
      job.allowedWorkerIds?.length &&
      (worker.id === undefined || !job.allowedWorkerIds.includes(worker.id))
    ) {
      return `The key of this model is not allowed on worker "${worker.name}"`;
    }
  }
  if (
    job.requiredCapability != null &&
    !(worker.capabilities ?? []).includes(job.requiredCapability)
  ) {
    return `Worker "${worker.name}" does not have ${job.requiredCapability}`;
  }

  return null;
}

// Does the worker have this capability (and is it switched on)? Used to refuse a run that could never start.
export function workerHasCapability(
  worker: Pick<Worker, 'enabled' | 'capabilities'> &
    Partial<Pick<Worker, 'jobsEnabled'>>,
  capability: string,
): boolean {
  return (
    worker.enabled &&
    worker.jobsEnabled !== false &&
    (worker.capabilities ?? []).includes(capability as WorkerCapability)
  );
}

// The SQL clause (starting with " AND") restricting the queued jobs a claiming worker may take. `params` already holds
// $1..$5 with the worker id at $5; this pushes its own parameters. A legacy worker (null) takes only unpinned jobs
// that need no capability.
export function claimEligibilitySql(
  worker:
    | (Pick<Worker, 'models' | 'capabilities'> &
        Partial<Pick<Worker, 'version'>>)
    | null,
  params: unknown[],
  unavailableCapabilities: readonly string[] = [],
): string {
  if (!worker) {
    return ` AND "targetWorkerId" IS NULL AND "requiredCapability" IS NULL AND model::text NOT IN ('custom', ${CODEX_MODELS_SQL})`;
  }

  // R4: an automatic retry stays off the worker that just failed it for a while (see AVOID_WORKER_MS); then any worker may take it.
  let eligibility = ` AND ("targetWorkerId" IS NULL OR "targetWorkerId" = $5) AND ("avoidWorkerId" IS NULL OR "avoidWorkerId" <> $5 OR "createdAt" < now() - interval '${AVOID_WORKER_MS / 60000} minutes')`;

  if (worker.models !== null) {
    params.push(worker.models);
    eligibility += ` AND model::text = ANY($${params.length}::text[])`;
  }

  // A custom job goes only to a worker that knows the model and whose id the job's key allows ($5 is this worker).
  eligibility += workerSupportsCustom(worker.version)
    ? ` AND (model::text <> 'custom' OR "providerCredentialId" IN (SELECT id FROM provider_credentials WHERE "allowedWorkerIds" IS NULL OR $5 = ANY("allowedWorkerIds")))`
    : ` AND model::text <> 'custom'`;

  // A Codex job goes only to a worker that can run Codex, and only while one of the account's sign-ins is free ($4 is the account): otherwise it waits
  // in the queue instead of being claimed and failed.
  eligibility += workerSupportsCodex(worker.version)
    ? ` AND (model::text NOT IN (${CODEX_MODELS_SQL}) OR EXISTS (${freeCodexSql('$4')}))`
    : ` AND model::text NOT IN (${CODEX_MODELS_SQL})`;

  params.push(
    (worker.capabilities ?? []).filter(
      (capability) => !unavailableCapabilities.includes(capability),
    ),
  );
  eligibility += ` AND ("requiredCapability" IS NULL OR "requiredCapability" = ANY($${params.length}::text[]))`;

  return eligibility;
}

// The same rule for a chat turn: the SQL clause (starting with " AND") over `chats c`, which a claiming worker adds to the
// pending-turn query. `params` already holds $1..$3; a worker that may take custom chats adds its id as $4. A legacy worker (null)
// and a worker too old to know the model never get a custom chat; otherwise only those whose key allows this worker.
export function claimCustomChatSql(
  worker: {
    id: number;
    version: string | null;
    capabilities?: string[] | null;
  } | null,
  params: unknown[],
): string {
  return (
    claimCodexChatSql(worker) +
    claimCustomOnlyChatSql(worker, params) +
    claimCapabilityChatSql(worker, params)
  );
}

// A Codex chat: only a worker that can run Codex, and only while a sign-in is free ($3 is the account in the turn query).
function claimCodexChatSql(
  worker: { id: number; version: string | null } | null,
): string {
  return worker && workerSupportsCodex(worker.version)
    ? ` AND (c.model::text NOT IN (${CODEX_MODELS_SQL}) OR EXISTS (${freeCodexSql('$3')}))`
    : ` AND c.model::text NOT IN (${CODEX_MODELS_SQL})`;
}

// The first worker release that can run a chat turn pinned to a capability (chatTurn.ts's dispatch on turn.requiredCapability, e.g.
// fusionChat.ts for 'fusion') rather than silently running it as an ordinary, tool-less conversation that never reaches the capability
// at all. Older workers may already have 'fusion' ticked for Worker jobs (a much older mechanism, worker-eligibility's capability
// check alone, no version gate) — this stops one of THOSE from being offered a fusion CHAT it would get visibly wrong.
export const MIN_CAPABILITY_CHAT_WORKER_VERSION = '0.4.0';

export function workerSupportsCapabilityChat(
  version: string | null | undefined,
): boolean {
  return versionAtLeast(version, MIN_CAPABILITY_CHAT_WORKER_VERSION);
}

// A chat that needs a worker capability (e.g. 'fusion'): only a worker new enough AND whose own `capabilities` has it may claim a
// turn — the same idea as a Job's requiredCapability (claimEligibilitySql), plus the version gate above. A legacy worker (null, a
// personal API key) never gets one: it reports no capabilities and no version.
export function claimCapabilityChatSql(
  worker: { version?: string | null; capabilities?: string[] | null } | null,
  params: unknown[],
): string {
  if (!worker || !workerSupportsCapabilityChat(worker.version)) {
    return ` AND c."requiredCapability" IS NULL`;
  }

  params.push(worker.capabilities ?? []);

  return ` AND (c."requiredCapability" IS NULL OR c."requiredCapability" = ANY($${params.length}::text[]))`;
}

function claimCustomOnlyChatSql(
  worker: { id: number; version: string | null } | null,
  params: unknown[],
): string {
  if (!worker || !workerSupportsCustom(worker.version)) {
    return ` AND c.model::text <> 'custom'`;
  }

  params.push(worker.id);

  return ` AND (c.model::text <> 'custom' OR c."providerCredentialId" IN (SELECT id FROM provider_credentials WHERE "allowedWorkerIds" IS NULL OR $${params.length} = ANY("allowedWorkerIds")))`;
}
