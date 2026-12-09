import { type HabrTopic, MAX_AGE_HOURS, PER_TOPIC_CAP } from './habr-defaults';
import type { HabrItem } from './habr-rss';

// Where an article was seen: `hub:<slug>` (a hub's feed) or `top` (the daily top).
export interface Candidate {
  item: HabrItem;
  sources: string[];
}

export interface ScoreSettings {
  topics: HabrTopic[];
  stopWords: string[];
  maxAgeHours?: number;
}

export interface Scored {
  item: HabrItem;
  score: number;
  /** Topic keys, strongest first. */
  topics: string[];
  primary: string;
  /** Habr's daily top had it. */
  top?: boolean;
  /** What the topic score was before a model's rating was blended in. */
  base?: number;
  /** A model's rating of this article, if it was rated. */
  rating?: { score: number; why: string; model: string };
}

const WORD_CHAR = '[\\p{L}\\p{N}]';
const regexCache = new Map<string, RegExp>();

export function normalize(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е');
}

// «нейросет*» is a prefix, anything else a whole word or phrase («ии» must not match «линии»); the spaces of a phrase match any run of spaces.
function keywordRegex(keyword: string): RegExp {
  const cached = regexCache.get(keyword);

  if (cached) return cached;

  const prefix = keyword.endsWith('*');
  const body = normalize(keyword.replace(/\*+$/, ''))
    .trim()
    .split(/\s+/)
    .map((word) => {
      // `word*` inside a phrase («языков* модел*»): each starred word is a prefix of its own.
      const star = word.endsWith('*');
      const core = word
        .replace(/\*+$/, '')
        .replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

      return star ? `${core}${WORD_CHAR}*` : core;
    })
    .join('\\s+');
  const re = new RegExp(
    `(?<!${WORD_CHAR})${body}${prefix ? '' : `(?!${WORD_CHAR})`}`,
    'u',
  );

  regexCache.set(keyword, re);

  return re;
}

export function matchesKeyword(text: string, keyword: string): boolean {
  return keywordRegex(keyword).test(normalize(text));
}

function anyKeyword(text: string, keywords: string[]): boolean {
  return keywords.some((keyword) => matchesKeyword(text, keyword));
}

/** The first stop word found in the title, the tags or the preview, or null. */
export function findStopWord(
  item: HabrItem,
  stopWords: string[],
): string | null {
  const text = [item.title, item.tags.join(' | '), item.preview].join(' | ');

  return stopWords.find((word) => matchesKeyword(text, word)) ?? null;
}

// A topic's strength for one article: its hub's feed 4, a keyword in the title 3, in a tag 2, in the preview 1 (each place counts once).
function topicStrength(candidate: Candidate, topic: HabrTopic): number {
  const { item, sources } = candidate;
  let strength = 0;

  if (topic.hubs.some((hub) => sources.includes(`hub:${hub}`))) strength += 4;
  if (anyKeyword(item.title, topic.keywords)) strength += 3;
  if (anyKeyword(item.tags.join(' | '), topic.keywords)) strength += 2;
  if (anyKeyword(item.preview, topic.keywords)) strength += 1;

  return strength;
}

/**
 * null = not for the digest: a stop word, too old, or no topic at all. Otherwise the strongest topic counts in full, the others by half, an article
 * Habr itself put in the daily top gets +4 (the one signal of «people rated it» the RSS carries), and a fresher one a little more (up to +1).
 */
export function scoreCandidate(
  candidate: Candidate,
  settings: ScoreSettings,
  now: Date,
): Scored | null {
  const maxAge = (settings.maxAgeHours ?? MAX_AGE_HOURS) * 3_600_000;
  const age = now.getTime() - candidate.item.publishedAt.getTime();

  if (age > maxAge) return null;
  if (findStopWord(candidate.item, settings.stopWords)) return null;

  const strengths = settings.topics
    .map((topic, order) => ({
      key: topic.key,
      order,
      strength: topicStrength(candidate, topic),
    }))
    .filter((entry) => entry.strength > 0)
    .sort((a, b) => b.strength - a.strength || a.order - b.order);

  if (strengths.length === 0) return null;

  const rest = strengths
    .slice(1)
    .reduce((sum, entry) => sum + entry.strength, 0);
  const top = candidate.sources.includes('top') ? 4 : 0;
  const fresh = Math.max(0, 1 - Math.max(0, age) / maxAge);

  return {
    item: candidate.item,
    score:
      Math.round((strengths[0].strength + rest / 2 + top + fresh) * 100) / 100,
    topics: strengths.map((entry) => entry.key),
    primary: strengths[0].key,
    top: top > 0,
  };
}

/**
 * The best `size`, spread over the topics: first the best article of each main topic, then (while places are left) a second from the same topic — at most
 * `cap` — and only then whatever scores highest. Without it the topics that score highest on average (AI and machine learning share most of their
 * vocabulary) fill all the places and the owner's other topics never show up.
 */
export function pickDigest(
  scored: Scored[],
  size: number,
  cap = PER_TOPIC_CAP,
): Scored[] {
  const sorted = [...scored].sort(
    (a, b) => b.score - a.score || b.item.id - a.item.id,
  );
  const chosen: Scored[] = [];
  const perTopic = new Map<string, number>();

  for (const limit of [1, cap, Number.POSITIVE_INFINITY]) {
    for (const entry of sorted) {
      if (chosen.length >= size) break;
      if (chosen.includes(entry)) continue;
      if ((perTopic.get(entry.primary) ?? 0) >= limit) continue;

      chosen.push(entry);
      perTopic.set(entry.primary, (perTopic.get(entry.primary) ?? 0) + 1);
    }
  }

  return chosen.sort((a, b) => b.score - a.score || b.item.id - a.item.id);
}
