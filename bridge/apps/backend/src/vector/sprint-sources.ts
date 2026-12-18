import { type Fetcher, githubFetch } from './github-collector';
import type { Candidate } from './sprint-pick';

// Where sprint material comes from. Pool of two: Habr's archive (what the Habr digest has already collected) and GitHub (well-known, recently maintained
// repositories by topic — a reference implementation to read through). One failing costs the sprint only its share; both failing leaves the practice item.

const WORD_CHAR = '[\\p{L}\\p{N}]';
const ARTICLE_MINUTES = 20;
const REPO_MINUTES = 40;
const SEARCH_API = 'https://api.github.com/search/repositories';
const MIN_STARS = 300;
const ACTIVE_DAYS = 180;
const PER_TOPIC = 5;
const PAUSE_WITH_TOKEN_MS = 2200;
const PAUSE_WITHOUT_TOKEN_MS = 6500;
const DESCRIPTION_CHARS = 110;

const normalize = (text: string): string =>
  text.toLowerCase().replace(/ё/g, 'е');

/** How many of the words start a word in the text (each counted once). Matching at a word's start keeps «rag» out of «storage» and finds «архитектур» in «архитектурный». */
export function matchedWords(text: string, words: string[]): number {
  const haystack = normalize(text);
  let count = 0;

  for (const word of new Set(words.map(normalize))) {
    const body = word
      .trim()
      .replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      .replace(/\s+/g, '\\s+');

    if (body && new RegExp(`(?<!${WORD_CHAR})${body}`, 'u').test(haystack))
      count += 1;
  }

  return count;
}

export interface HabrRow {
  id: number;
  title: string;
  link: string;
  tags: string[];
  author: string | null;
}

/** Rows the database prefiltered loosely (substring) → candidates that really match, with the number of matched words as relevance. */
export function habrCandidates(rows: HabrRow[], words: string[]): Candidate[] {
  return rows.flatMap((row) => {
    const relevance = matchedWords(`${row.title} ${row.tags.join(' ')}`, words);

    if (relevance === 0) return [];

    return [
      {
        source: 'habr' as const,
        kind: 'article' as const,
        ref: String(row.id),
        title: row.title,
        url: row.link,
        tags: row.tags,
        author: row.author,
        relevance: Math.min(3, relevance),
        minutes: ARTICLE_MINUTES,
      },
    ];
  });
}

interface ApiRepo {
  full_name?: string;
  html_url?: string;
  description?: string | null;
  stargazers_count?: number;
  topics?: string[];
  owner?: { login?: string };
}

async function searchTopic(
  topic: string,
  since: string,
  tokens: string[],
  fetcher: Fetcher,
): Promise<ApiRepo[]> {
  const url = `${SEARCH_API}?${new URLSearchParams({
    q: `topic:${topic} stars:>${MIN_STARS} pushed:>${since} fork:false archived:false`,
    sort: 'stars',
    order: 'desc',
    per_page: String(PER_TOPIC),
  })}`;
  let response: Response | undefined;

  // Pool: each token in order, then none (public search needs none).
  for (const token of [...tokens, undefined]) {
    response = await fetcher(url, token);

    if (
      token !== undefined &&
      (response.status === 401 || response.status === 403)
    )
      continue;

    break;
  }

  if (!response || !response.ok) {
    if (response?.status === 403 || response?.status === 429) {
      throw new Error('GitHub: исчерпан лимит поиска, повторю позже');
    }

    throw new Error(`GitHub search ${response?.status ?? 'без ответа'}`);
  }

  const body = (await response.json()) as { items?: unknown };

  return Array.isArray(body.items) ? (body.items as ApiRepo[]) : [];
}

/** Popular, recently pushed repositories of the topics. A topic that cannot be read is skipped when others can; all of them failing throws. */
export async function githubRepoCandidates(
  topics: string[],
  now: Date,
  tokens: string[],
  fetcher: Fetcher = githubFetch,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<Candidate[]> {
  const since = new Date(now.getTime() - ACTIVE_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const pause =
    tokens.length > 0 ? PAUSE_WITH_TOKEN_MS : PAUSE_WITHOUT_TOKEN_MS;
  const found = new Map<string, Candidate>();
  let failures = 0;
  let lastError: unknown = null;

  for (const [index, topic] of topics.entries()) {
    if (index > 0) await sleep(pause);

    try {
      for (const repo of await searchTopic(topic, since, tokens, fetcher)) {
        if (!repo.full_name || !repo.html_url || found.has(repo.full_name))
          continue;

        const stars = repo.stargazers_count ?? 0;
        const description = (repo.description ?? '')
          .trim()
          .slice(0, DESCRIPTION_CHARS);

        found.set(repo.full_name, {
          source: 'github',
          kind: 'repo',
          ref: repo.full_name,
          title: description
            ? `${repo.full_name} — ${description}`
            : repo.full_name,
          url: repo.html_url,
          tags: [...(repo.topics ?? []), topic],
          author: repo.owner?.login ?? null,
          relevance: 1 + Math.min(1, Math.log10(Math.max(stars, 1)) / 5),
          minutes: REPO_MINUTES,
        });
      }
    } catch (error) {
      failures += 1;
      lastError = error;
    }
  }

  if (failures > 0 && failures === topics.length) {
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  return [...found.values()];
}
