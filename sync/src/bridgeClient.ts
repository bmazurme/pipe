import { loadCredentials, saveRefreshToken } from './credentials.js';
import type { StoredFileResponse } from './types.js';

// Matches bridge's own REFRESH_COOKIE_NAME
// (apps/backend/src/auth/refresh-cookie.ts) — a plain string here rather
// than a shared package, since sync-cli intentionally has zero dependency on
// bridge's codebase.
const REFRESH_COOKIE_NAME = 'bridgeRefreshToken';

// Without this, a hung bridge/network connection blocks `push`/`pull`
// forever — there was no AbortSignal anywhere on these requests before.
// Transfers get a longer budget than plain API calls since a parcel upload/
// download can be a real file, not just a JSON round trip.
const API_TIMEOUT_MS = 20_000;
const TRANSFER_TIMEOUT_MS = 120_000;

function extractRotatedRefreshToken(response: Response): string | undefined {
  for (const cookie of response.headers.getSetCookie()) {
    const [nameValue] = cookie.split(';');
    const separator = nameValue.indexOf('=');
    if (separator === -1) continue;

    const name = nameValue.slice(0, separator).trim();
    if (name !== REFRESH_COOKIE_NAME) continue;

    return decodeURIComponent(nameValue.slice(separator + 1).trim());
  }
  return undefined;
}

async function refreshAccessToken(apiUrl: string): Promise<string> {
  const { refreshToken } = loadCredentials();

  const response = await fetch(`${apiUrl}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { Cookie: `${REFRESH_COOKIE_NAME}=${refreshToken}` },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(
      `Bridge login refresh failed (${response.status}). The stored refresh token is ` +
        'likely expired or revoked — run "sync-cli login <refreshToken>" again.',
    );
  }

  const rotated = extractRotatedRefreshToken(response);
  if (rotated) {
    saveRefreshToken(rotated);
  }

  const body = (await response.json()) as { accessToken?: unknown };
  if (typeof body?.accessToken !== 'string' || body.accessToken === '') {
    throw new Error('Bridge login refresh response did not include a string "accessToken".');
  }
  return body.accessToken;
}

export interface QuestionCardSummary {
  taskKey: string;
  project: string | null;
  openCount: number;
  archived: boolean;
  questions: Array<{ id: number; text: string; resolved: boolean; jobId: number | null }>;
}

export interface WorkerJobSummary {
  id: number;
  status: string;
  model: string | null;
  taskKey: string | null;
  errorMessage: string | null;
  workerName: string | null;
  createdAt: string | null;
  finishedAt: string | null;
}

// A bridge answer with an error status. Thrown by createJob so the caller can tell "bridge refused" (no job exists)
// from a timeout / network error (bridge may have created the job).
export class BridgeHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'BridgeHttpError';
  }
}

export class BridgeClient {
  private accessToken: string | undefined;

  constructor(private readonly apiUrl: string) {}

  private async authHeader(): Promise<Record<string, string>> {
    // An API key (see "login-api-key") needs no refresh dance at all — it's
    // a static credential, presented as-is until revoked.
    const { apiKey } = loadCredentials();
    if (apiKey) {
      return { Authorization: `Bearer ${apiKey}` };
    }

    if (!this.accessToken) {
      this.accessToken = await refreshAccessToken(this.apiUrl);
    }
    return { Authorization: `Bearer ${this.accessToken}` };
  }

  // Access tokens are short-lived, so a long-running client (agentRunner,
  // gitlabWorker, pull polling) will eventually see a 401 from a stale cached
  // token. On refresh-token login, drop the cache and retry exactly once; a
  // second 401 is returned as-is for the caller to report. API-key login has
  // nothing to refresh.
  private async request(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const send = async () =>
      fetch(url, {
        ...init,
        // Merge, don't replace: auth wins, but a caller's Content-Type survives.
        headers: { ...(init.headers as Record<string, string> | undefined), ...(await this.authHeader()) },
        signal: AbortSignal.timeout(timeoutMs),
      });

    const response = await send();
    if (response.status !== 401 || loadCredentials().apiKey) {
      return response;
    }

    this.accessToken = undefined;
    return send();
  }

  // filter mirrors bridge's own ListFilesQueryDto (channel/taskKey/direction)
  // — all optional, an empty filter lists everything, same as before this
  // existed. Lets a caller match a parcel by its addressing metadata
  // instead of guessing from its filename (IMPROVEMENTS_TECH.md 2.3).
  async listFiles(
    filter: { channel?: string; taskKey?: string; direction?: 'outbound' | 'result' } = {},
  ): Promise<StoredFileResponse[]> {
    const query = new URLSearchParams();
    if (filter.channel) query.set('channel', filter.channel);
    if (filter.taskKey) query.set('taskKey', filter.taskKey);
    if (filter.direction) query.set('direction', filter.direction);
    const qs = query.size > 0 ? `?${query.toString()}` : '';

    const response = await this.request(`${this.apiUrl}/api/v1/storage${qs}`, {}, API_TIMEOUT_MS);

    if (!response.ok) {
      throw new Error(`Failed to list storage files (${response.status})`);
    }

    return (await response.json()) as StoredFileResponse[];
  }

  // meta is optional addressing metadata (see bridge's
  // StoredFile.channel/taskKey/direction, IMPROVEMENTS_TECH.md 2.3) — lets a
  // pull/list consumer filter by it server-side instead of guessing from
  // the filename pattern, the same storage API every client already uses.
  async upload(
    filename: string,
    buffer: Buffer,
    meta: { channel?: string; taskKey?: string; direction?: 'outbound' | 'result' } = {},
  ): Promise<StoredFileResponse> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)]), filename);
    if (meta.channel) form.append('channel', meta.channel);
    if (meta.taskKey) form.append('taskKey', meta.taskKey);
    if (meta.direction) form.append('direction', meta.direction);

    const response = await this.request(
      `${this.apiUrl}/api/v1/storage`,
      { method: 'POST', body: form },
      TRANSFER_TIMEOUT_MS,
    );

    if (!response.ok) {
      throw new Error(`Upload failed (${response.status}): ${await response.text()}`);
    }

    return (await response.json()) as StoredFileResponse;
  }

  // Queues a worker job for an already-uploaded parcel; the result comes back to Storage under the same taskKey.
  // `includeHistory` makes bridge mix in the summarised outcomes of earlier worker runs of the same task (the parcel's taskKey);
  // it is sent only when true, so a plain call posts exactly the body it always did.
  // `timeoutSec` (bridge: 300–14400) overrides the worker's own job time limit; absent = the worker's limit applies.
  // `notBefore` (a future moment, at most 7 days ahead) holds the job until then; absent = as soon as a worker is free.
  // `reviewModel` (another model than `model`) has a second model check the result; `reviewMaxRounds` (0–3) caps the redo rounds; both absent = no check.
  // `notifyOnFinish` makes bridge send a Telegram message when the job ends (deployment owner only); sent only when true.
  async createJob(
    sourceFileId: number,
    model: string,
    options: {
      includeHistory?: boolean;
      contextId?: number;
      timeoutSec?: number;
      notBefore?: Date;
      fallbackModels?: string[];
      reviewModel?: string;
      reviewMaxRounds?: number;
      notifyOnFinish?: boolean;
    } = {},
  ): Promise<{ id: number; status: string }> {
    const response = await this.request(
      `${this.apiUrl}/api/v1/worker/jobs`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceFileId,
          model,
          ...(options.includeHistory ? { includeHistory: true } : {}),
          ...(options.contextId !== undefined ? { contextId: options.contextId } : {}),
          ...(options.timeoutSec !== undefined ? { timeoutSec: options.timeoutSec } : {}),
          ...(options.notBefore !== undefined ? { notBefore: options.notBefore.toISOString() } : {}),
          ...(options.fallbackModels?.length ? { fallbackModels: options.fallbackModels } : {}),
          ...(options.reviewModel !== undefined ? { reviewModel: options.reviewModel } : {}),
          ...(options.reviewMaxRounds !== undefined ? { reviewMaxRounds: options.reviewMaxRounds } : {}),
          ...(options.notifyOnFinish ? { notifyOnFinish: true } : {}),
        }),
      },
      API_TIMEOUT_MS,
    );

    if (!response.ok) {
      throw new BridgeHttpError(`Creating worker job failed (${response.status}): ${await response.text()}`, response.status);
    }

    return (await response.json()) as { id: number; status: string };
  }

  // The state of a job this account created. With `logsFrom` bridge sends only the log text after that many characters (and the
  // whole length as `logsLength`), so a poll does not re-download a log it has already seen.
  async getJob(
    id: number,
    logsFrom?: number,
  ): Promise<{
    id: number;
    status: string;
    errorMessage: string | null;
    logs: string | null;
    logsLength?: number;
    sourceFileId: number | null;
    updatedAt: string | null;
  }> {
    const query = logsFrom === undefined ? '' : `?logsFrom=${logsFrom}`;
    const response = await this.request(`${this.apiUrl}/api/v1/worker/jobs/${id}${query}`, {}, API_TIMEOUT_MS);

    if (!response.ok) {
      throw new BridgeHttpError(`Reading worker job #${id} failed (${response.status}): ${await response.text()}`, response.status);
    }

    const job = (await response.json()) as {
      id: number;
      status: string;
      errorMessage?: string | null;
      logs?: string | null;
      logsLength?: number;
      sourceFileId?: number | null;
      updatedAt?: string | null;
    };

    return {
      id: job.id,
      status: job.status,
      errorMessage: job.errorMessage ?? null,
      logs: typeof job.logs === "string" ? job.logs : null,
      logsLength: job.logsLength,
      sourceFileId: job.sourceFileId ?? null,
      updatedAt: job.updatedAt ?? null,
    };
  }

  // The account's jobs changed after `date` (`GET /worker/jobs?updatedAfter=`), used to find the retry bridge queued for a failed job.
  async listJobsUpdatedAfter(date: Date): Promise<Array<{ id: number; status: string; sourceFileId: number | null }>> {
    const response = await this.request(
      `${this.apiUrl}/api/v1/worker/jobs?updatedAfter=${encodeURIComponent(date.toISOString())}`,
      {},
      API_TIMEOUT_MS,
    );

    if (!response.ok) {
      throw new Error(`Listing worker jobs failed (${response.status}): ${await response.text()}`);
    }

    const jobs = (await response.json()) as Array<{ id: number; status: string; sourceFileId?: number | null }>;

    return jobs.map((j) => ({ id: j.id, status: j.status, sourceFileId: j.sourceFileId ?? null }));
  }

  // The newest worker jobs of the account (`GET /worker/jobs?limit=`), without their logs.
  async listJobs(limit: number): Promise<WorkerJobSummary[]> {
    const response = await this.request(`${this.apiUrl}/api/v1/worker/jobs?limit=${limit}`, {}, API_TIMEOUT_MS);

    if (!response.ok) {
      throw new Error(`Listing worker jobs failed (${response.status}): ${await response.text()}`);
    }

    const jobs = (await response.json()) as Array<Record<string, unknown>>;
    const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

    return jobs.map((j) => ({
      id: j.id as number,
      status: String(j.status),
      model: str(j.model),
      taskKey: str(j.taskKey),
      errorMessage: str(j.errorMessage),
      workerName: str(j.workerName),
      createdAt: str(j.createdAt),
      finishedAt: str(j.finishedAt),
    }));
  }

  // The account's question cards (`GET /questions`): open ones, or the archived ones with `archived`.
  async listQuestions(archived: boolean): Promise<QuestionCardSummary[]> {
    const response = await this.request(
      `${this.apiUrl}/api/v1/questions${archived ? '?archived=true' : ''}`,
      {},
      API_TIMEOUT_MS,
    );

    if (!response.ok) {
      throw new Error(`Listing questions failed (${response.status}): ${await response.text()}`);
    }

    return (await response.json()) as QuestionCardSummary[];
  }

  // Stops a worker job: a queued one is cancelled at once, a running one is asked to stop (`force` sent only when true).
  // A 409 means the job already finished.
  async cancelJob(id: number, force = false): Promise<{ id: number; status: string }> {
    const response = await this.request(
      `${this.apiUrl}/api/v1/worker/jobs/${id}/cancel`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(force ? { force: true } : {}),
      },
      API_TIMEOUT_MS,
    );

    if (response.status === 409) {
      let status = 'finished';
      try {
        const body = (await response.json()) as { message?: unknown };
        const found = typeof body.message === 'string' ? /\b(succeeded|failed|cancelled)\b/.exec(body.message) : null;
        if (found) status = found[1];
      } catch {
        // keep the generic wording
      }
      throw new Error(`Worker job #${id} is already ${status}, nothing to stop.`);
    }
    if (!response.ok) {
      throw new Error(`Cancelling worker job #${id} failed (${response.status}): ${await response.text()}`);
    }

    return (await response.json()) as { id: number; status: string };
  }

  // Queues a finished worker job again (POST /worker/jobs/:id/retry); only the fields that are set are sent.
  // A 409 means the job is not finished yet, or its source parcel was already consumed.
  async retryJob(
    id: number,
    options: { model?: string; timeoutSec?: number } = {},
  ): Promise<{ id: number; status: string; model?: string | null }> {
    const body: { model?: string; timeoutSec?: number } = {};
    if (options.model !== undefined) body.model = options.model;
    if (options.timeoutSec !== undefined) body.timeoutSec = options.timeoutSec;

    const response = await this.request(
      `${this.apiUrl}/api/v1/worker/jobs/${id}/retry`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      API_TIMEOUT_MS,
    );

    if (response.status === 409) {
      let message = '';
      try {
        const parsed = (await response.json()) as { message?: unknown };
        if (typeof parsed.message === 'string') message = parsed.message;
      } catch {
        // keep the generic wording
      }
      const unfinished = /\b(queued|running)\b/.exec(message);
      if (unfinished) throw new Error(`Worker job #${id} is still ${unfinished[1]}.`);
      throw new Error(
        `Worker job #${id} cannot be retried: its source parcel was already consumed.${message ? ` (${message})` : ''}`,
      );
    }
    if (!response.ok) {
      throw new Error(`Retrying worker job #${id} failed (${response.status}): ${await response.text()}`);
    }

    return (await response.json()) as { id: number; status: string; model?: string | null };
  }

  // Note: bridge deletes the stored file server-side once this download
  // succeeds (mailbox semantics — see storage.controller.ts) so this can
  // only be consumed once.
  async download(id: number): Promise<Buffer> {
    const response = await this.request(
      `${this.apiUrl}/api/v1/storage/${id}/download`,
      {},
      TRANSFER_TIMEOUT_MS,
    );

    if (!response.ok) {
      throw new Error(`Download failed (${response.status})`);
    }

    return Buffer.from(await response.arrayBuffer());
  }

  // Non-destructive read: the file stays on bridge until delete() is called,
  // so a caller can decrypt/extract/write first and only then consume it.
  async peek(id: number): Promise<Buffer> {
    const response = await this.request(`${this.apiUrl}/api/v1/storage/${id}/peek`, {}, TRANSFER_TIMEOUT_MS);

    if (!response.ok) {
      throw new Error(`Peek failed (${response.status})`);
    }

    return Buffer.from(await response.arrayBuffer());
  }

  async delete(id: number): Promise<void> {
    const response = await this.request(`${this.apiUrl}/api/v1/storage/${id}`, { method: 'DELETE' }, API_TIMEOUT_MS);

    if (!response.ok) {
      throw new Error(`Delete failed (${response.status})`);
    }
  }
}
