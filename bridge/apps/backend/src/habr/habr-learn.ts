import { normalize } from './habr-score';

// What the owner's 👍/👎 on past digests say about their taste. Two uses: a score nudge from the tags and the author of each article (works when no model
// answers, so the fallback learns too), and a few liked / disliked titles that are shown to the model that rates the next digest.
export interface Voted {
  title: string;
  tags: string[];
  author: string | null;
  /** 1 = 👍, -1 = 👎. */
  feedback: number;
}

export interface Taste {
  weights: Map<string, number>;
  /** Newest first. */
  liked: string[];
  disliked: string[];
  likes: number;
  dislikes: number;
}

const MAX_WEIGHT = 3;
const TAG_FACTOR = 0.5;
const AUTHOR_FACTOR = 0.75;
export const MAX_AFFINITY = 3;
const TITLES_SHOWN = 8;
const TITLE_CHARS = 110;

const tagKey = (tag: string) => `tag:${normalize(tag).trim()}`;
const authorKey = (author: string) => `author:${normalize(author).trim()}`;

/** `rows` newest first. A key's weight is its net votes, capped at ±3 so that one author or tag never decides everything. */
export function learnTaste(rows: Voted[]): Taste {
  const net = new Map<string, number>();
  const liked: string[] = [];
  const disliked: string[] = [];
  let likes = 0;
  let dislikes = 0;

  for (const row of rows) {
    const vote = row.feedback > 0 ? 1 : row.feedback < 0 ? -1 : 0;

    if (vote === 0) continue;

    if (vote > 0) {
      likes += 1;
      liked.push(row.title.slice(0, TITLE_CHARS));
    } else {
      dislikes += 1;
      disliked.push(row.title.slice(0, TITLE_CHARS));
    }

    const keys = new Set(row.tags.map(tagKey));

    if (row.author) keys.add(authorKey(row.author));

    for (const key of keys) net.set(key, (net.get(key) ?? 0) + vote);
  }

  const weights = new Map<string, number>();

  for (const [key, value] of net) {
    const capped = Math.max(-MAX_WEIGHT, Math.min(MAX_WEIGHT, value));

    if (capped !== 0) weights.set(key, capped);
  }

  return {
    weights,
    liked: liked.slice(0, TITLES_SHOWN),
    disliked: disliked.slice(0, TITLES_SHOWN),
    likes,
    dislikes,
  };
}

/** A nudge to an article's topic score, −3…+3: its tags count half each, its author three quarters; capped so a vote never beats a topic. */
export function affinity(
  item: { tags: string[]; author: string | null },
  taste: Taste,
): number {
  if (taste.weights.size === 0) return 0;

  let sum = 0;

  for (const tag of new Set(item.tags.map(tagKey))) {
    sum += (taste.weights.get(tag) ?? 0) * TAG_FACTOR;
  }

  if (item.author) {
    sum += (taste.weights.get(authorKey(item.author)) ?? 0) * AUTHOR_FACTOR;
  }

  return (
    Math.round(Math.max(-MAX_AFFINITY, Math.min(MAX_AFFINITY, sum)) * 100) / 100
  );
}

/** For /habr_taste: the strongest likes and dislikes, as plain names. */
export function strongest(
  taste: Taste,
  limit = 6,
): { liked: string[]; disliked: string[] } {
  const entries = [...taste.weights].map(([key, weight]) => ({
    name: key.replace(/^tag:/, '#').replace(/^author:/, '@'),
    weight,
  }));
  const pick = (sign: 1 | -1) =>
    entries
      .filter((entry) => Math.sign(entry.weight) === sign)
      .sort(
        (a, b) =>
          Math.abs(b.weight) - Math.abs(a.weight) ||
          a.name.localeCompare(b.name),
      )
      .slice(0, limit)
      .map(
        (entry) =>
          `${entry.name} (${entry.weight > 0 ? '+' : ''}${entry.weight})`,
      );

  return { liked: pick(1), disliked: pick(-1) };
}
