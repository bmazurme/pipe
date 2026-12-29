import type { ResType } from '@reports/shared';
import {
  GitlabApiError,
  gitlabFetch as sharedGitlabFetch,
  getIssue as sharedGetIssue,
  getIssueImages as sharedGetIssueImages,
  MAX_TOTAL_IMAGE_BYTES,
  type GitlabNote,
  type IssueImage,
  listAssignedOpenIssues as sharedListAssignedOpenIssues,
  listIssueNotes as sharedListIssueNotes,
  listMergeRequestsForBranch,
} from '@pipe/protocol';

import { describeFetchError } from '../utils/describe-fetch-error';
import { getSettings } from '../settings/props';

// Translates the shared module's errors into reports' own localized shape —
// a GitlabApiError (bad HTTP status) becomes a Russian message built from
// its status/body, anything else (a network failure) goes through
// describeFetchError the same as every other reports HTTP client.
function translateGitlabError(error: unknown, url: string): Error {
  if (error instanceof GitlabApiError) {
    return new Error(`GitLab API вернул ошибку ${error.status}${error.body ? `: ${error.body}` : ''}`);
  }
  return describeFetchError(error, url);
}

// Built on the shared GitLab fetch helper (IMPROVEMENTS_TECH.md 2.1) — this
// wrapper exists because reports reads apiUrl/token from a global Settings
// singleton instead of taking them as explicit params (sync's shape), and
// localizes its error messages into Russian for the Subscription UI's
// stream, neither of which the shared module does on its own.
async function gitlabFetch(url: string, privateToken: string, init: RequestInit = {}): Promise<Response> {
  return sharedGitlabFetch(url, privateToken, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  }).catch((error) => {
    throw translateGitlabError(error, url);
  });
}

export async function listAssignedOpenIssues(): Promise<ResType[]> {
  const { gitlabUrl, privateToken, userId } = getSettings();

  if (!gitlabUrl || !privateToken) {
    return [];
  }

  const issues = await sharedListAssignedOpenIssues(gitlabUrl, privateToken, { assigneeId: userId }).catch((error) => {
    throw translateGitlabError(error, gitlabUrl);
  });

  return issues as unknown as ResType[];
}

// Keyed by the credentials it was fetched with: Settings can change at
// runtime (another account's token, a fixed URL), and every task branch is
// named after this user.
let cachedUsername: { key: string; username: string } | undefined;

export async function getCurrentUsername(): Promise<string> {
  const { gitlabUrl, privateToken } = getSettings();

  if (!gitlabUrl || !privateToken) {
    throw new Error('Интеграция с GitLab не настроена: укажите адрес и токен на странице Settings');
  }

  const key = `${gitlabUrl}\n${privateToken}`;

  if (cachedUsername?.key === key) {
    return cachedUsername.username;
  }

  const response = await gitlabFetch(`${gitlabUrl}/user`, privateToken);
  const user = await response.json() as { username: string };

  cachedUsername = { key, username: user.username };

  return user.username;
}

export async function addIssueNote(projectId: number | string, iid: number | string, body: string): Promise<void> {
  const { gitlabUrl, privateToken } = getSettings();
  const url = `${gitlabUrl}/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(iid)}/notes`;

  await gitlabFetch(url, privateToken, { method: 'POST', body: JSON.stringify({ body }) });
}

export async function getIssue(projectId: number | string, iid: number | string): Promise<ResType> {
  const { gitlabUrl, privateToken } = getSettings();

  const issue = await sharedGetIssue(gitlabUrl, privateToken, projectId, iid).catch((error) => {
    throw translateGitlabError(error, gitlabUrl);
  });

  return issue as unknown as ResType;
}

export type { GitlabNote };

// The issue's comments (system notes left out), oldest first — they travel in the parcel next to the description.
export async function getIssueNotes(projectId: number | string, iid: number | string): Promise<GitlabNote[]> {
  const { gitlabUrl, privateToken } = getSettings();

  return sharedListIssueNotes(gitlabUrl, privateToken, projectId, iid).catch((error) => {
    throw translateGitlabError(error, gitlabUrl);
  });
}

export async function getIssueTimeStats(projectId: number | string, iid: number | string): Promise<{ humanTimeEstimate: string | null }> {
  const issue = await getIssue(projectId, iid);

  return { humanTimeEstimate: issue.time_stats?.human_time_estimate ?? null };
}

export async function setIssueTimeEstimate(projectId: number | string, iid: number | string, duration: string): Promise<void> {
  const { gitlabUrl, privateToken } = getSettings();
  const url = `${gitlabUrl}/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(iid)}/time_estimate?duration=${encodeURIComponent(duration)}`;

  await gitlabFetch(url, privateToken, { method: 'POST' });
}

export type { IssueImage };

// The download itself is shared with sync (@pipe/protocol's getIssueImages);
// this wrapper only supplies apiUrl/token from Settings and words the
// warnings in Russian, with the failure translated like every other
// GitLab error here.
export async function getIssueImages(description: string, projectId?: string | number): Promise<IssueImage[]> {
  const { gitlabUrl, privateToken } = getSettings();
  if (!gitlabUrl || !privateToken) {
    return [];
  }

  return sharedGetIssueImages(gitlabUrl, privateToken, description, {
    projectId,
    onWarn: (warning) => {
      if (warning.kind === 'limit') {
        console.warn(`Изображения issue превысили лимит ${MAX_TOTAL_IMAGE_BYTES} байт — остальные пропущены.`);
        return;
      }
      const url = warning.url ?? gitlabUrl;
      console.warn(`Не удалось скачать изображение из описания issue (${url}):`, translateGitlabError(warning.error, url));
    },
  });
}

export type OpenedMergeRequest = { url: string; iid: number; created: boolean };
export type OpenMergeRequestResult = { opened: OpenedMergeRequest } | { opened: null; reason: string };

// Finds the opened merge request of the branch, or creates one. Never merges.
// A 4xx from GitLab (e.g. the source branch is not on the remote yet) is
// reported as «not opened» instead of thrown, so publish can go on.
export async function openMergeRequest(
  projectId: number | string,
  sourceBranch: string,
  targetBranch: string,
  title: string,
  description: string,
): Promise<OpenMergeRequestResult> {
  const { gitlabUrl, privateToken } = getSettings();
  const base = `${gitlabUrl}/projects/${encodeURIComponent(String(projectId))}/merge_requests`;

  try {
    const existing = await listMergeRequestsForBranch(gitlabUrl, privateToken, projectId, sourceBranch);
    const open = existing.find((mr) => mr.state === 'opened');

    if (open) {
      return { opened: { url: open.web_url, iid: open.iid, created: false } };
    }

    const response = await sharedGitlabFetch(base, privateToken, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_branch: sourceBranch,
        target_branch: targetBranch,
        title,
        description,
        remove_source_branch: true,
      }),
    });
    const created = (await response.json()) as { iid: number; web_url: string };

    return { opened: { url: created.web_url, iid: created.iid, created: true } };
  } catch (error) {
    if (error instanceof GitlabApiError && error.status >= 400 && error.status < 500) {
      return { opened: null, reason: error.body || `GitLab API вернул ошибку ${error.status}` };
    }

    throw translateGitlabError(error, base);
  }
}
