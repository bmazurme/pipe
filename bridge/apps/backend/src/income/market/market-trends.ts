import { MARKET_TERMS } from './market-terms';

// Shares of the vocabulary's terms among the postings first seen in the last 4 weeks, against the 4 weeks before — where the market goes.

export const WINDOW_DAYS = 28;
// Fewer postings than this in a window and a share is noise: no trend is claimed.
export const MIN_JOBS = 20;
const DAY_MS = 24 * 3_600_000;

export interface SeenJob {
  firstSeenAt: Date;
  terms: string[];
  worldwide: boolean;
}

export interface TermTrend {
  key: string;
  label: string;
  countNow: number;
  shareNow: number;
  countBefore: number;
  /** null = the earlier window had too few postings to compare. */
  shareBefore: number | null;
  /** In points of share (0.05 = +5 п.п.); null = no trend yet. */
  change: number | null;
  inProfile: boolean;
}

export interface MarketTrends {
  jobsNow: number;
  jobsBefore: number;
  worldwideShare: number | null;
  /** The earlier window has enough postings: changes mean something. */
  hasTrend: boolean;
  terms: TermTrend[];
}

export function marketTrends(
  jobs: SeenJob[],
  now: Date,
  profileText: string,
): MarketTrends {
  const age = (job: SeenJob) =>
    (now.getTime() - job.firstSeenAt.getTime()) / DAY_MS;
  const recent = jobs.filter((job) => age(job) >= 0 && age(job) < WINDOW_DAYS);
  const earlier = jobs.filter(
    (job) => age(job) >= WINDOW_DAYS && age(job) < 2 * WINDOW_DAYS,
  );
  const hasTrend = recent.length >= MIN_JOBS && earlier.length >= MIN_JOBS;
  const profile = profileText.toLowerCase();
  const count = (list: SeenJob[], key: string) =>
    list.filter((job) => job.terms.includes(key)).length;

  const terms = MARKET_TERMS.map((term) => {
    const countNow = count(recent, term.key);
    const countBefore = count(earlier, term.key);
    const shareNow = recent.length ? countNow / recent.length : 0;
    const shareBefore =
      earlier.length >= MIN_JOBS ? countBefore / earlier.length : null;

    return {
      key: term.key,
      label: term.label,
      countNow,
      shareNow,
      countBefore,
      shareBefore,
      change: hasTrend && shareBefore !== null ? shareNow - shareBefore : null,
      inProfile: term.pattern.test(profile),
    };
  }).sort((a, b) => b.shareNow - a.shareNow);

  return {
    jobsNow: recent.length,
    jobsBefore: earlier.length,
    worldwideShare: recent.length
      ? recent.filter((job) => job.worldwide).length / recent.length
      : null,
    hasTrend,
    terms,
  };
}

const pct = (share: number) => `${Math.round(share * 100)}%`;
const points = (change: number) =>
  `${change >= 0 ? '+' : '−'}${Math.abs(Math.round(change * 100))} п.п.`;

export function rising(trends: MarketTrends, n = 5): TermTrend[] {
  return trends.terms
    .filter((t) => t.change !== null && t.change >= 0.01)
    .sort((a, b) => (b.change ?? 0) - (a.change ?? 0))
    .slice(0, n);
}

export function falling(trends: MarketTrends, n = 5): TermTrend[] {
  return trends.terms
    .filter((t) => t.change !== null && t.change <= -0.01)
    .sort((a, b) => (a.change ?? 0) - (b.change ?? 0))
    .slice(0, n);
}

// The market as the ideas' prompt reads it: aggregates only, nothing about the owner. Empty while there is too little data to say anything.
export function marketForPrompt(trends: MarketTrends): string {
  if (trends.jobsNow < MIN_JOBS) return '';

  const top = trends.terms
    .filter((t) => t.countNow > 0)
    .slice(0, 8)
    .map((t) => `${t.label} ${pct(t.shareNow)}`);
  const lines = [
    `Рынок удалённых вакансий за 4 недели (${trends.jobsNow} новых): чаще всего — ${top.join(', ')}.`,
  ];

  if (trends.hasTrend) {
    const up = rising(trends).map((t) => `${t.label} ${points(t.change ?? 0)}`);
    const down = falling(trends).map(
      (t) => `${t.label} ${points(t.change ?? 0)}`,
    );

    if (up.length) lines.push(`Растёт к прошлым 4 неделям: ${up.join(', ')}`);
    if (down.length) lines.push(`Падает: ${down.join(', ')}`);
  }

  return lines.join('\n');
}

export function weeklyMarketText(trends: MarketTrends): string {
  const top = trends.terms
    .filter((t) => t.countNow > 0)
    .slice(0, 6)
    .map((t) => `${t.label} ${pct(t.shareNow)}`);
  const mine = trends.terms
    .filter((t) => t.inProfile && t.countNow > 0)
    .map(
      (t) =>
        `${t.label} ${pct(t.shareNow)}${t.change !== null ? ` (${points(t.change)})` : ''}`,
    );
  const lines = [
    `📈 Доход · рынок удалённых вакансий: ${trends.jobsNow} новых за 4 недели${trends.worldwideShare !== null ? `, для любой страны — ${pct(trends.worldwideShare)}` : ''}`,
    '',
  ];

  lines.push(`Чаще всего: ${top.join(', ') || '—'}`);

  if (trends.hasTrend) {
    lines.push(
      `Растёт: ${
        rising(trends)
          .map((t) => `${t.label} ${points(t.change ?? 0)}`)
          .join(', ') || 'заметного роста нет'
      }`,
    );
    lines.push(
      `Падает: ${
        falling(trends)
          .map((t) => `${t.label} ${points(t.change ?? 0)}`)
          .join(', ') || 'заметного падения нет'
      }`,
    );
  } else {
    lines.push(
      `Динамики пока нет: для сравнения нужно по ${MIN_JOBS} вакансий в обоих окнах по 4 недели (сейчас ${trends.jobsNow} и ${trends.jobsBefore}).`,
    );
  }

  if (mine.length) lines.push(`Из вашего профиля: ${mine.join(', ')}`);

  lines.push(
    '',
    'ЧТО СДЕЛАТЬ: ничего — это данные. Идеи стартапов учитывают их сами; подробности — Доход → Рынок.',
  );

  return lines.join('\n');
}
