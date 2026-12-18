import { type Fetcher, githubFetch } from './github-collector';
import type { Direction } from './directions';

// Where the demand for a direction is read from. Pool: every source is read on its own and one that fails costs the forecast only its share of the demand
// (the others still count; none = «спрос не измерен», not zero). A new source is one more entry of the list the service builds — a third one (hh.ru needs an
// application token, anonymous requests get 403, so it is not here) changes no other code.

export interface SignalSource {
  key: string;
  label: string;
  /** One number per direction id. Throws when the source cannot be read as a whole — a partial reading would make the shares inconsistent. */
  collect(
    directions: readonly Direction[],
    now: Date,
  ): Promise<Record<string, number>>;
}

export const WINDOW_DAYS = 90;
const SEARCH_API = 'https://api.github.com/search/repositories';
// GitHub's search is limited to 30 requests a minute with a token and 10 without.
const PAUSE_WITH_TOKEN_MS = 2200;
const PAUSE_WITHOUT_TOKEN_MS = 6500;

export function sinceOf(now: Date): string {
  return new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60_000)
    .toISOString()
    .slice(0, 10);
}

/** Repositories with a topic created in the last WINDOW_DAYS days: what people have started lately, not what has piled up over years. */
export async function githubTopicCount(
  topic: string,
  since: string,
  tokens: string[],
  fetcher: Fetcher = githubFetch,
): Promise<number> {
  const url = `${SEARCH_API}?${new URLSearchParams({ q: `topic:${topic} created:>${since}`, per_page: '1' })}`;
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

  const body = (await response.json()) as { total_count?: unknown };

  return typeof body.total_count === 'number' ? body.total_count : 0;
}

export function githubTopicsSource(
  tokens: string[],
  fetcher: Fetcher = githubFetch,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
): SignalSource {
  return {
    key: 'github-topics',
    label: 'GitHub: новые репозитории по темам',
    async collect(directions, now) {
      const since = sinceOf(now);
      const pause =
        tokens.length > 0 ? PAUSE_WITH_TOKEN_MS : PAUSE_WITHOUT_TOKEN_MS;
      const out: Record<string, number> = {};
      let first = true;

      for (const direction of directions) {
        let sum = 0;

        for (const topic of direction.githubTopics) {
          if (!first) await sleep(pause);

          first = false;
          sum += await githubTopicCount(topic, since, tokens, fetcher);
        }

        out[direction.id] = sum;
      }

      return out;
    },
  };
}

/** Counts Habr articles published since a date whose title or tags contain any of the patterns (already `%word%`). */
export type HabrCounter = (patterns: string[], since: Date) => Promise<number>;

export function habrSource(count: HabrCounter): SignalSource {
  return {
    key: 'habr',
    label: 'Habr: статьи из подборки',
    async collect(directions, now) {
      const since = new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60_000);
      const out: Record<string, number> = {};

      for (const direction of directions) {
        out[direction.id] = await count(
          direction.habrWords.map((word) => `%${word.replace(/[%_\\]/g, '')}%`),
          since,
        );
      }

      return out;
    },
  };
}
