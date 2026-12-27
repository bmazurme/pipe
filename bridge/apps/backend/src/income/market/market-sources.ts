import type { PageFetcher } from '../grants/fetch-page';
import { termsOf } from './market-terms';

// Terms are looked for in the title and the board's own tags/categories only: a description's boilerplate («AI-first company», «security and
// compliance») would count almost every posting for the same few terms (tried on real answers 2026-12-27: «AI/ML» in 56% with descriptions).
// One posting as the market statistics need it — never its text: its id (so a posting seen again is not counted again), the vocabulary terms it
// mentions, and whether anyone from any country may apply.
export interface MarketJob {
  id: string;
  terms: string[];
  worldwide: boolean;
}

export interface MarketSource {
  key: string;
  name: string;
  homepage: string;
  read(fetch: PageFetcher): Promise<MarketJob[]>;
}

const listOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : [];
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const anywhere = (location: string) =>
  !location.trim() || /worldwide|anywhere|global/i.test(location);

async function json(fetch: PageFetcher, url: string): Promise<unknown> {
  const text = await fetch(url);

  try {
    return JSON.parse(text);
  } catch {
    throw new Error('ответ не JSON (сайт мог поменять API)');
  }
}

// Remotive (no key; «max. 4 times a day»; postings 24 h late). Read once a day.
export function parseRemotive(body: unknown): MarketJob[] {
  const jobs = (body as { jobs?: unknown })?.jobs;

  if (!Array.isArray(jobs))
    throw new Error('нет списка jobs (сайт мог поменять API)');

  return jobs.map((job: Record<string, unknown>) => ({
    id: String(job.id),
    terms: termsOf(
      [str(job.title), str(job.category), ...listOf(job.tags)].join(' '),
    ),
    worldwide: anywhere(str(job.candidate_required_location)),
  }));
}

// RemoteOK (no key; the first element is the legal notice, not a posting).
export function parseRemoteOk(body: unknown): MarketJob[] {
  if (!Array.isArray(body))
    throw new Error('ответ не список (сайт мог поменять API)');

  return body
    .filter(
      (job: Record<string, unknown>) =>
        job && job.id !== undefined && (job.position || job.tags),
    )
    .map((job: Record<string, unknown>) => ({
      id: String(job.id),
      terms: termsOf([str(job.position), ...listOf(job.tags)].join(' ')),
      worldwide: anywhere(str(job.location)),
    }));
}

// Himalayas (no key; responses cached an hour; a «personal agent» may read it, not collect in bulk — a few pages a day).
export function parseHimalayas(body: unknown): {
  jobs: MarketJob[];
  next: string | null;
} {
  const page = body as { jobs?: unknown; nextCursor?: unknown };

  if (!Array.isArray(page?.jobs))
    throw new Error('нет списка jobs (сайт мог поменять API)');

  return {
    jobs: page.jobs.map((job: Record<string, unknown>) => ({
      id: str(job.guid) || str(job.applicationLink) || str(job.title),
      terms: termsOf(
        [
          str(job.title),
          ...listOf(job.categories),
          ...listOf(job.parentCategories),
        ]
          .join(' ')
          // Himalayas writes categories with hyphens: «Machine-Learning-Engineer».
          .replace(/-/g, ' '),
      ),
      worldwide: listOf(job.locationRestrictions).length === 0,
    })),
    next:
      typeof page.nextCursor === 'string' && page.nextCursor
        ? page.nextCursor
        : null,
  };
}

const HIMALAYAS_PAGES = 3;

// A pool of three independent boards: one that fails costs only its own postings and is named.
export const MARKET_SOURCES: MarketSource[] = [
  {
    key: 'remotive',
    name: 'Remotive',
    homepage: 'https://remotive.com/remote-jobs',
    async read(fetch) {
      return parseRemotive(
        await json(fetch, 'https://remotive.com/api/remote-jobs?limit=200'),
      );
    },
  },
  {
    key: 'remoteok',
    name: 'Remote OK',
    homepage: 'https://remoteok.com/',
    async read(fetch) {
      return parseRemoteOk(await json(fetch, 'https://remoteok.com/api'));
    },
  },
  {
    key: 'himalayas',
    name: 'Himalayas',
    homepage: 'https://himalayas.app/jobs',
    async read(fetch) {
      const jobs: MarketJob[] = [];
      let cursor: string | null = null;

      for (let page = 0; page < HIMALAYAS_PAGES; page += 1) {
        const url = `https://himalayas.app/jobs/api?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const result = parseHimalayas(await json(fetch, url));

        jobs.push(...result.jobs);
        cursor = result.next;

        if (!cursor) break;
      }

      return jobs;
    },
  },
];
