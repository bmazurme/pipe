import { githubDispatcher } from '../common/github-dispatcher';
import type { RepoFact } from './evidence-rules';

const API = 'https://api.github.com';
const TIMEOUT_MS = 20_000;
const MAX_REPOS = 30;
const CONCURRENCY = 4;
// A GitHub login: letters, digits and single hyphens, up to 39.
export const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

interface ApiRepo {
  name: string;
  full_name: string;
  fork: boolean;
  topics?: string[];
  size: number;
  pushed_at: string | null;
}

export type Fetcher = (
  url: string,
  token: string | undefined,
) => Promise<Response>;

// Pool: the tokens in order (a higher rate limit, and the account's own private repositories), then the same request without any when GitHub refuses them
// (a fine-grained token of another account is refused on foreign repositories) — public data needs none. A rate limit is an error, said as such.
export const githubFetch: Fetcher = (url, token) =>
  fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ntlstl-bridge-vector',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    dispatcher: githubDispatcher(),
  } as RequestInit);

async function getJson<T>(
  url: string,
  tokens: string[],
  fetcher: Fetcher,
): Promise<T> {
  // Pool: each token in order, then no token at all — public data needs none.
  const order: Array<string | undefined> = [...tokens, undefined];
  let response: Response | undefined;

  for (const token of order) {
    response = await fetcher(url, token);

    if (
      token !== undefined &&
      (response.status === 401 || response.status === 403)
    ) {
      continue;
    }

    break;
  }

  if (!response || !response.ok) {
    if (
      response?.status === 403 &&
      response.headers.get('x-ratelimit-remaining') === '0'
    ) {
      throw new Error('GitHub: исчерпан лимит запросов, повторю позже');
    }

    if (response?.status === 404) throw new Error('GitHub: аккаунт не найден');

    throw new Error(`GitHub ${response?.status ?? 'без ответа'}`);
  }

  return (await response.json()) as T;
}

/** The token (of those given) that belongs to `login`, i.e. may list that account's private repositories too; undefined when none does. */
async function ownTokenOf(
  login: string,
  tokens: string[],
  fetcher: Fetcher,
): Promise<string | undefined> {
  for (const token of tokens) {
    try {
      const me = await getJson<{ login?: string }>(
        `${API}/user`,
        [token],
        fetcher,
      );

      if (me.login?.toLowerCase() === login.toLowerCase()) return token;
    } catch {
      // A token that cannot even say whose it is is no better than none for this.
    }
  }

  return undefined;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (let i = next++; i < items.length; i = next++)
        out[i] = await fn(items[i]);
    }),
  );

  return out;
}

/**
 * The non-fork repositories of one account (the newest MAX_REPOS by push) with their languages. Public ones always; the account's private ones too when one of
 * the tokens is that account's own (`VECTOR_GITHUB_TOKEN`: the owner keeps their repositories private by default, so a profile of public ones alone would be empty).
 * Throws when the account cannot be read at all.
 */
export async function collectGithub(
  login: string,
  tokens: string[] = [],
  fetcher: Fetcher = githubFetch,
): Promise<RepoFact[]> {
  if (!LOGIN_RE.test(login))
    throw new Error(`«${login.slice(0, 40)}» — не логин GitHub`);

  const own = await ownTokenOf(login, tokens, fetcher);
  const pool = own ? [own, ...tokens.filter((token) => token !== own)] : tokens;
  const publicList = `${API}/users/${login}/repos?type=owner&sort=pushed&per_page=100`;
  let repos: ApiRepo[];

  try {
    repos = await getJson<ApiRepo[]>(
      own
        ? `${API}/user/repos?affiliation=owner&sort=pushed&per_page=100`
        : publicList,
      pool,
      fetcher,
    );
  } catch (error) {
    // The own listing needs more than the token may allow: the public one still works.
    if (!own) throw error;

    repos = await getJson<ApiRepo[]>(publicList, pool, fetcher);
  }
  const chosen = repos
    .filter((repo) => !repo.fork && repo.pushed_at)
    .sort((a, b) => Date.parse(b.pushed_at!) - Date.parse(a.pushed_at!))
    .slice(0, MAX_REPOS);

  const facts = await mapLimit(
    chosen,
    CONCURRENCY,
    async (repo): Promise<RepoFact | null> => {
      try {
        const languages = await getJson<Record<string, number>>(
          `${API}/repos/${repo.full_name}/languages`,
          pool,
          fetcher,
        );

        return {
          ref: repo.full_name,
          languages,
          topics: repo.topics ?? [],
          sizeKb: repo.size,
          pushedAt: new Date(repo.pushed_at!),
        };
      } catch {
        // One repository that does not answer must not cost the others.
        return null;
      }
    },
  );

  return facts.filter((fact): fact is RepoFact => fact !== null);
}
