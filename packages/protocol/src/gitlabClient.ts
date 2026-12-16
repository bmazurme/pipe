// Shared GitLab REST plumbing for sync's and reports' own GitLab clients
// (IMPROVEMENTS_TECH.md 2.1) — the actual duplicated code between them was
// the authenticated-fetch-with-timeout-and-error-throw boilerplate, not
// their business logic: sync takes apiUrl/token as explicit params (no
// config of its own beyond sync.config.json/.sync-credentials.json),
// reports reads a global settings singleton and localizes its error
// messages into Russian for its UI. Both keep their own thin wrapper file
// (sync/src/gitlabClient.ts, reports/.../subscription/gitlab-client.ts)
// built on top of what's here, rather than importing this directly, so
// neither has to give up its own config source or error-message language.
import { extractMarkdownImageRefs } from './markdownImages.js';

const DEFAULT_TIMEOUT_MS = 30_000;

export class GitlabApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly url: string,
    public readonly body: string,
  ) {
    super(`GitLab API returned ${status} for ${url}${body ? `: ${body}` : ''}`);
    this.name = 'GitlabApiError';
  }
}

// url is always the full absolute URL — both products already build it
// themselves (apiUrl + path, or an already-absolute image URL) before
// calling this, so there's no apiUrl/path-splitting to get wrong here.
const ISSUES_PER_PAGE = 100;
// A hard stop (2 000 issues) so a server that never reports the last page cannot loop forever.
const MAX_ISSUE_PAGES = 20;

// One retry for a read that hit a passing fault: GitLab answers 429 under rate limiting and 502/503/504 during its own deploys, and a fetch
// can fail on the network (a TypeError). Only reads are retried (GET/HEAD): a repeated POST can log time twice or post a note twice. A timeout
// (AbortSignal.timeout) is not retried: the wait was already as long as the caller allowed.
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const DEFAULT_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 10_000;

export interface GitlabFetchOptions {
  /** Waits between the first attempt and the retry; replaced in tests so they do not sleep. */
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// `Retry-After: <seconds>` (an HTTP date is not parsed: the default applies), capped, so a server cannot park a caller for minutes.
function retryDelayMs(response: Response): number {
  const seconds = Number(response.headers.get('Retry-After'));

  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_DELAY_MS) : DEFAULT_RETRY_DELAY_MS;
}

const isReadMethod = (init: RequestInit) => ['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase());

export async function gitlabFetch(
  url: string,
  privateToken: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  options: GitlabFetchOptions = {},
): Promise<Response> {
  const attempt = () =>
    fetch(url, {
      ...init,
      headers: { 'Private-Token': privateToken, ...(init.headers ?? {}) },
      // each attempt has its own deadline: the retry is not left with what the first one did not use
      signal: AbortSignal.timeout(timeoutMs),
    });
  const sleep = options.sleep ?? realSleep;
  const mayRetry = isReadMethod(init);

  let response: Response;
  try {
    response = await attempt();
  } catch (error) {
    if (!mayRetry || !(error instanceof TypeError)) throw error;
    await sleep(DEFAULT_RETRY_DELAY_MS);
    response = await attempt();
  }

  if (mayRetry && RETRYABLE_STATUSES.has(response.status)) {
    // the body of the answer being thrown away is released, not waited for
    void response.body?.cancel().catch(() => undefined);
    await sleep(retryDelayMs(response));
    response = await attempt();
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new GitlabApiError(response.status, url, body);
  }

  return response;
}

// Deliberately just the fields an actual consumer reads so far (id/iid/
// project_id/title/description from sync/reports' original clients;
// state/user_notes_count added for harness's own live check,
// IMPROVEMENTS_HARNESS.md 1.2) — reports' own ResType is a richer,
// independently-typed superset for its own UI needs; this isn't meant to
// replace it, only to be the common wire shape this module's own fetch
// functions return. state/user_notes_count are optional even though
// GitLab's real API always sends them, so a literal object in an existing
// test fixture that predates this field (e.g. pushIssue.test.ts's own
// `issue: GitlabIssue = {...}`) doesn't have to grow one to keep compiling.
export interface GitlabIssue {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string | null;
  state?: string;
  user_notes_count?: number;
  labels?: string[];
}

// A comment on an issue, as GitLab's notes API returns it — only what a parcel needs. `system` notes ("changed the
// description", "added label") are GitLab's own activity log, not discussion.
export interface GitlabNote {
  id: number;
  body: string;
  system: boolean;
  created_at: string;
  author?: { name?: string; username?: string } | null;
}

// A hard stop so a server that never reports the last page cannot loop forever (100 × 20 notes).
const MAX_NOTE_PAGES = 20;

// The issue's comments, oldest first, system notes left out.
export async function listIssueNotes(
  apiUrl: string,
  privateToken: string,
  projectId: string | number,
  iid: string | number,
): Promise<GitlabNote[]> {
  const params = new URLSearchParams({ sort: 'asc', order_by: 'created_at', per_page: String(ISSUES_PER_PAGE) });
  const base = `${apiUrl}/projects/${encodeURIComponent(String(projectId))}/issues/${encodeURIComponent(String(iid))}/notes`;

  const notes: GitlabNote[] = [];
  let page: string | null = '1';

  for (let fetched = 0; page && fetched < MAX_NOTE_PAGES; fetched += 1) {
    params.set('page', page);

    const response = await gitlabFetch(`${base}?${params.toString()}`, privateToken);
    const batch = (await response.json()) as unknown;

    if (Array.isArray(batch)) notes.push(...(batch as GitlabNote[]));
    page = response.headers.get('x-next-page')?.trim() || null;
  }

  return notes.filter((note) => !note.system && typeof note.body === 'string' && note.body.trim().length > 0);
}

export async function getIssue(
  apiUrl: string,
  privateToken: string,
  projectId: string | number,
  iid: string | number,
): Promise<GitlabIssue> {
  const url = `${apiUrl}/projects/${encodeURIComponent(String(projectId))}/issues/${encodeURIComponent(String(iid))}`;
  const response = await gitlabFetch(url, privateToken);

  return (await response.json()) as GitlabIssue;
}

// Without an assigneeId, scope=assigned_to_me lets GitLab resolve "me" from
// the token itself (sync's shape — it has no separate stored user id). With
// one, scope=all + an explicit assignee_id (reports' shape — it stores a
// configurable userId in Settings, which isn't necessarily the token's own
// identity) is used instead. These are genuinely different queries, not a
// stylistic difference — keep both call shapes exactly as each product
// already relied on.
export async function listAssignedOpenIssues(
  apiUrl: string,
  privateToken: string,
  options: { assigneeId?: string | number } = {},
): Promise<GitlabIssue[]> {
  const params = new URLSearchParams();
  if (options.assigneeId !== undefined) {
    params.set('assignee_id', String(options.assigneeId));
    params.set('scope', 'all');
  } else {
    params.set('scope', 'assigned_to_me');
  }
  params.set('state', 'opened');
  // GitLab's default page is 20; without this (and the page loop below) everything past the
  // twentieth assigned issue was silently missing from sync, reports and harness.
  params.set('per_page', String(ISSUES_PER_PAGE));

  const issues: GitlabIssue[] = [];
  let page: string | null = '1';

  for (let fetched = 0; page && fetched < MAX_ISSUE_PAGES; fetched += 1) {
    params.set('page', page);

    const response = await gitlabFetch(`${apiUrl}/issues?${params.toString()}`, privateToken);

    issues.push(...((await response.json()) as GitlabIssue[]));
    // GitLab names the following page in X-Next-Page, and leaves it empty on the last one.
    page = response.headers.get('x-next-page')?.trim() || null;
  }

  return issues;
}

// GitLab's standard MR list entity carries a `pipeline` summary field
// (status, among others) inline — no second call needed to know the HEAD
// pipeline's state for each MR returned here. No `state` filter is sent, so
// this returns opened/closed/merged alike (GitLab's own default for this
// endpoint when the param is omitted) — a merged MR with a failed pipeline
// is exactly the "published — done, but actually broken" case
// IMPROVEMENTS_HARNESS.md 1.2 exists to catch.
export interface GitlabMergeRequest {
  iid: number;
  title: string;
  state: string;
  web_url: string;
  pipeline: { status: string } | null;
}

export async function listMergeRequestsForBranch(
  apiUrl: string,
  privateToken: string,
  projectId: string | number,
  sourceBranch: string,
): Promise<GitlabMergeRequest[]> {
  const params = new URLSearchParams({ source_branch: sourceBranch, order_by: 'updated_at' });
  const url = `${apiUrl}/projects/${encodeURIComponent(String(projectId))}/merge_requests?${params.toString()}`;
  const response = await gitlabFetch(url, privateToken);

  return (await response.json()) as GitlabMergeRequest[];
}

// IMPROVEMENTS_HARNESS.md 4.2 — logs actual time spent (GitLab's own
// `/spend` quick action, same REST endpoint), deliberately NOT
// time_estimate (reports' own setIssueTimeEstimate, a different field for
// a different purpose — how long something is expected to take, not how
// long it took). `duration` is GitLab's own syntax (e.g. "2h30m", "1d").
// Writing here instead of only estimating matters: reports' own monthly
// report (reports/src/reports/handler.ts) already reads issues' time_stats
// from GitLab — logging spent time through this makes it show up there
// automatically, no new reports-side code needed at all.
export async function addSpentTime(
  apiUrl: string,
  privateToken: string,
  projectId: string | number,
  iid: string | number,
  duration: string,
): Promise<void> {
  const url = `${apiUrl}/projects/${encodeURIComponent(String(projectId))}/issues/${encodeURIComponent(String(iid))}/add_spent_time?duration=${encodeURIComponent(duration)}`;
  await gitlabFetch(url, privateToken, { method: 'POST' });
}

// Posts a comment on the issue — the same note reports' publish step leaves.
export async function addIssueNote(
  apiUrl: string,
  privateToken: string,
  projectId: string | number,
  iid: string | number,
  body: string,
): Promise<void> {
  const url = `${apiUrl}/projects/${encodeURIComponent(String(projectId))}/issues/${encodeURIComponent(String(iid))}/notes`;
  await gitlabFetch(url, privateToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
}

export interface IssueImage {
  relPath: string;
  base64: string;
}

// What getIssueImages skipped and why, for the caller to word in its own
// language (sync logs English, reports Russian): 'http' is a bad status
// (error is the GitlabApiError), 'network' any other fetch failure, 'limit'
// the total-size cap below — everything after it was dropped.
export interface IssueImageWarning {
  kind: 'http' | 'network' | 'limit';
  url?: string;
  status?: number;
  error?: unknown;
}

// GitLab stores uploaded issue images under /uploads/<hash>/<filename>
// relative to the instance root, not the API base (apiUrl is ".../api/v4").
// Only refs to this same instance's /uploads/ are fetched (resolveIssueUploadUrl); a
// link to any other host in the description is left alone.
export const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;

export async function getIssueImages(
  apiUrl: string,
  privateToken: string,
  description: string,
  options: { onWarn?: (warning: IssueImageWarning) => void; projectId?: string | number } = {},
): Promise<IssueImage[]> {
  const warn = options.onWarn ?? (() => {});
  const instanceRoot = apiUrl.replace(/\/api\/v4\/?$/, '');
  const refs = extractMarkdownImageRefs(description);

  const images: IssueImage[] = [];
  const usedNames = new Set<string>();
  let totalBytes = 0;

  for (const ref of refs) {
    // Only this instance's own /uploads/ qualify (see resolveIssueUploadUrl): a look-alike host in the description must never
    // receive the private token.
    const absoluteUrl = resolveIssueUploadUrl(instanceRoot, ref.url);
    if (!absoluteUrl) {
      continue;
    }

    // The web path /uploads/<secret>/<file> wants a browser session and answers a Private-Token with a 302 to the sign-in page;
    // the project's uploads API (GitLab 17.4+) takes the token. An older GitLab answers it 404 — then the web path is tried as before.
    const apiUploadUrl = options.projectId === undefined ? null : projectUploadApiUrl(apiUrl, options.projectId, absoluteUrl, instanceRoot);

    let response: Response | undefined;
    let failure: unknown;
    for (const candidate of apiUploadUrl ? [apiUploadUrl, absoluteUrl] : [absoluteUrl]) {
      try {
        // A redirect is not followed (it would carry Private-Token along) — the 3xx comes back as a non-ok status and the image
        // is skipped below.
        response = await gitlabFetch(candidate, privateToken, { redirect: 'manual' });
        break;
      } catch (error) {
        failure = error;
      }
    }
    if (!response) {
      if (failure instanceof GitlabApiError) {
        warn({ kind: 'http', url: absoluteUrl, status: failure.status, error: failure });
      } else {
        warn({ kind: 'network', url: absoluteUrl, error: failure });
      }
      continue;
    }

    const bytes = await readBodyWithinBudget(response, MAX_TOTAL_IMAGE_BYTES - totalBytes);
    if (!bytes) {
      warn({ kind: 'limit' });
      break;
    }
    totalBytes += bytes.length;

    let name = ref.url.split('/').pop() || 'image';
    while (usedNames.has(name)) {
      name = `${usedNames.size}-${name}`;
    }
    usedNames.add(name);

    images.push({ relPath: `issue-images/${name}`, base64: bytes.toString('base64') });
  }

  return images;
}

// The body as a Buffer, or null (with the body cancelled) as soon as it is known to exceed budget bytes — from Content-Length
// before anything is read, else from a running count while streaming — so an oversized upload is never buffered whole.
async function readBodyWithinBudget(response: Response, budget: number): Promise<Buffer | null> {
  const declaredLength = Number(response.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declaredLength) && declaredLength > budget) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) {
    return Buffer.alloc(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    received += value.byteLength;
    if (received > budget) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks, received);
}

// GET /projects/:id/uploads/:secret/:filename for an upload URL of the form <root>/uploads/<secret>/<filename>, else null.
function projectUploadApiUrl(apiUrl: string, projectId: string | number, uploadUrl: string, instanceRoot: string): string | null {
  const rootPath = new URL(instanceRoot).pathname.replace(/\/+$/, '');
  const match = new URL(uploadUrl).pathname.slice(rootPath.length).match(/^\/uploads\/([^/]+)\/([^/]+)$/);

  return match ? `${apiUrl}/projects/${encodeURIComponent(String(projectId))}/uploads/${match[1]}/${match[2]}` : null;
}

// Resolves a markdown image ref from an issue description to the URL it is
// safe to fetch with the private token, or null if it must not be fetched.
// Only GitLab's own uploads on this very instance qualify: the origin has to
// match exactly (a plain prefix test let `https://gitlab.example.com.evil.net`
// and `https://gitlab.example.com@evil.net` through), no userinfo, and the
// path — after URL normalization, so `/uploads/../api` does not count — has
// to sit under the instance's `/uploads/`. Callers should also fetch with
// `redirect: 'manual'`: fetch keeps a custom Private-Token header on a
// cross-origin redirect, unlike Authorization.
export function resolveIssueUploadUrl(instanceRoot: string, ref: string): string | null {
  try {
    const root = new URL(instanceRoot);
    const rootPath = root.pathname.replace(/\/+$/, '');
    const url = ref.startsWith('/') ? new URL(`${root.origin}${rootPath}${ref}`) : new URL(ref);
    if (url.origin !== root.origin || url.username || url.password) {
      return null;
    }
    if (!url.pathname.startsWith(`${rootPath}/uploads/`)) {
      return null;
    }

    return url.href;
  } catch {
    return null;
  }
}
