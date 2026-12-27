import {
  type GrantItem,
  parseFasieProgram,
  parseNgiCalls,
  parseNlnetFeed,
  parseNlnetPropose,
} from './grant-parsers';
import type { PageFetcher } from './fetch-page';

export interface GrantSource {
  key: string;
  /** Shown to the owner. */
  name: string;
  /** The page a person opens to check the source by hand. */
  homepage: string;
  read(fetch: PageFetcher, now: Date): Promise<GrantItem[]>;
}

// ФАСИЕ programs read (each page has a table of its competitions). «ИнноШкольник» is for schoolchildren and left out; the rest are collected and the
// owner reads who can apply — the module does not decide for him.
export const FASIE_PROGRAMS = [
  'programma-start',
  'programma-umnik',
  'programma-studstartup',
  'programma-razvitie',
  'programma-kommertsializatsiya',
  'programma-internatsionalizatsiya',
];

// Three independent sources (a pool): one that fails or changed its pages costs only its own items, and is named.
export const GRANT_SOURCES: GrantSource[] = [
  {
    key: 'nlnet',
    name: 'NLnet',
    homepage: 'https://nlnet.nl/propose/',
    // Two ways to the same fact: the proposal page, then the news feed.
    async read(fetch, now) {
      try {
        const items = parseNlnetPropose(
          await fetch('https://nlnet.nl/propose/'),
          'https://nlnet.nl/propose/',
          now,
        );

        if (items.length > 0) return items;
      } catch {
        // The feed below is the second way.
      }

      return parseNlnetFeed(await fetch('https://nlnet.nl/feed.atom'), now);
    },
  },
  {
    key: 'ngi',
    name: 'NGI (EU)',
    homepage: 'https://ngi.eu/opencalls/',
    async read(fetch, now) {
      return parseNgiCalls(
        await fetch('https://ngi.eu/opencalls/'),
        'https://ngi.eu/opencalls/',
        now,
      );
    },
  },
  {
    key: 'fasie',
    name: 'ФАСИЕ',
    homepage: 'https://fasie.ru/programs/',
    // Each program page on its own: one that fails costs its rows only; all failing is the source failing.
    async read(fetch, now) {
      const items: GrantItem[] = [];
      const failures: string[] = [];

      for (const program of FASIE_PROGRAMS) {
        const url = `https://fasie.ru/programs/${program}/`;

        try {
          items.push(...parseFasieProgram(await fetch(url), url, program, now));
        } catch (error) {
          failures.push(
            `${program}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      if (items.length === 0 && failures.length > 0)
        throw new Error(failures.join('; '));

      return items;
    },
  },
];
