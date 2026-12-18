import { githubDispatcher } from '../common/github-dispatcher';

// Creates a repository for the owner with their own GitHub token (VECTOR-PLAN.md, 7.2). One call, no retries inside: the pool of tokens and the manual way
// are the caller's. The token is only ever put in the Authorization header — never in a message, a log line or an error.
const API = 'https://api.github.com';
const TIMEOUT_MS = 20_000;

export type RepoFetcher = (url: string, init: RequestInit) => Promise<Response>;

export type CreateKind = 'auth' | 'rate' | 'exists' | 'invalid' | 'network';

export type CreateResult =
  | {
      ok: true;
      fullName: string;
      url: string;
      defaultBranch: string;
      isPrivate: boolean;
    }
  | { ok: false; kind: CreateKind; reason: string };

export interface RepoInfo {
  fullName: string;
  url: string;
  defaultBranch: string;
  isPrivate: boolean;
  createdAt: Date | null;
}

const realFetch: RepoFetcher = (url, init) =>
  fetch(url, { ...init, dispatcher: githubDispatcher() } as RequestInit);

function headers(token: string, json: boolean): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ntlstl-bridge-vector/1',
    Authorization: `Bearer ${token}`,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

async function messageOf(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {
      message?: string;
      errors?: Array<{ message?: string }>;
    };

    return [body.message, ...(body.errors ?? []).map((e) => e.message)]
      .filter(Boolean)
      .join('; ')
      .slice(0, 200);
  } catch {
    return '';
  }
}

/**
 * `POST /user/repos`. A repository is private unless `isPrivate` is false; the caller passes the owner's setting (private by default). The answer is read
 * back: a repository that came out public while private was asked for is reported as such, not trusted.
 */
export async function createGithubRepo(
  token: string,
  input: { name: string; description: string; isPrivate: boolean },
  fetcher: RepoFetcher = realFetch,
): Promise<CreateResult> {
  let response: Response;

  try {
    response = await fetcher(`${API}/user/repos`, {
      method: 'POST',
      headers: headers(token, true),
      body: JSON.stringify({
        name: input.name,
        description: input.description,
        private: input.isPrivate,
        auto_init: true,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    return {
      ok: false,
      kind: 'network',
      reason: `GitHub не ответил: ${error instanceof Error ? error.name : 'ошибка сети'}`,
    };
  }

  if (response.status === 201) {
    const repo = (await response.json()) as {
      full_name: string;
      html_url: string;
      default_branch?: string;
      private?: boolean;
    };

    return {
      ok: true,
      fullName: repo.full_name,
      url: repo.html_url,
      defaultBranch: repo.default_branch || 'main',
      isPrivate: repo.private === true,
    };
  }

  const detail = await messageOf(response);

  if (response.status === 401)
    return {
      ok: false,
      kind: 'auth',
      reason: `токен не принят (401${detail ? `: ${detail}` : ''})`,
    };

  if (response.status === 403) {
    const limited =
      response.headers.get('x-ratelimit-remaining') === '0' ||
      /rate limit/i.test(detail);

    return {
      ok: false,
      kind: limited ? 'rate' : 'auth',
      reason: limited
        ? 'лимит запросов GitHub'
        : `токену не хватает прав (403${detail ? `: ${detail}` : ''})`,
    };
  }

  if (response.status === 404)
    return {
      ok: false,
      kind: 'auth',
      reason:
        'токен не может создавать репозитории в этом аккаунте (404 — так GitHub отвечает токену без нужного права)',
    };

  if (response.status === 422)
    return /already exists/i.test(detail)
      ? { ok: false, kind: 'exists', reason: 'такое имя уже занято' }
      : {
          ok: false,
          kind: 'invalid',
          reason: `GitHub не принял имя или описание${detail ? `: ${detail}` : ''}`,
        };

  return {
    ok: false,
    kind: 'network',
    reason: `GitHub ответил ${response.status}`,
  };
}

/** Who the token belongs to (null when GitHub does not answer or refuses the token). */
export async function githubLoginOf(
  token: string,
  fetcher: RepoFetcher = realFetch,
): Promise<string | null> {
  try {
    const response = await fetcher(`${API}/user`, {
      headers: headers(token, false),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) return null;

    const body = (await response.json()) as { login?: string };

    return body.login ?? null;
  } catch {
    return null;
  }
}

/** One repository, or null when it is not there (or not visible to the token). */
export async function getGithubRepo(
  token: string,
  fullName: string,
  fetcher: RepoFetcher = realFetch,
): Promise<RepoInfo | null> {
  try {
    const response = await fetcher(`${API}/repos/${fullName}`, {
      headers: headers(token, false),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) return null;

    const repo = (await response.json()) as {
      full_name: string;
      html_url: string;
      default_branch?: string;
      private?: boolean;
      created_at?: string;
    };

    return {
      fullName: repo.full_name,
      url: repo.html_url,
      defaultBranch: repo.default_branch || 'main',
      isPrivate: repo.private === true,
      createdAt: repo.created_at ? new Date(repo.created_at) : null,
    };
  } catch {
    return null;
  }
}
