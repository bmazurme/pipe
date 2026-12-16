// A5 — what the owner does with what the analysis proposes, and why they say no. Pure: the service reads the proposals of the analysis runs and the
// pull requests that were closed without a merge; this turns them into the figures of the Quality page and into the weekly message that says which
// kinds of proposal are not wanted (so the owner can steer the analysis, and the next analysis is told the same through buildProposalDigest).
import { categoryLabel } from './analysis';
import { DECLINE_REASONS, type DeclineReason } from './improve-shared';

export type ReasonCounts = Record<DeclineReason, number>;

export const emptyReasons = (): ReasonCounts =>
  Object.fromEntries(
    DECLINE_REASONS.map((reason) => [reason, 0]),
  ) as ReasonCounts;

const isReason = (value: unknown): value is DeclineReason =>
  typeof value === 'string' &&
  (DECLINE_REASONS as readonly string[]).includes(value);

// The words for a reason, in the weekly message (the Quality page has its own labels).
export const REASON_TEXT: Record<DeclineReason, string> = {
  'too-small': 'слишком мелко',
  wrong: 'неверно',
  duplicate: 'дубликат',
  'not-now': 'не сейчас',
  'already-done': 'уже сделано',
};

export interface ProposalRow {
  category: string;
  issueNumber?: number;
  started?: boolean;
  duplicateOf?: number;
  declined?: { reason: string };
}

export interface ProposalCategoryFigures {
  category: string;
  made: number;
  /** Filed as an issue or started. */
  accepted: number;
  declined: number;
  /** Turned out to repeat something that exists (the analysis noticed it itself). */
  duplicate: number;
  /** Nothing has happened to it: it waits for the owner. */
  pending: number;
  declinedByReason: ReasonCounts;
  /** accepted / (accepted + declined): of what the owner decided, how much they wanted. Null when nothing was decided. */
  acceptedRate: number | null;
}

export interface ProposalFigures extends Omit<
  ProposalCategoryFigures,
  'category'
> {
  byCategory: ProposalCategoryFigures[];
}

const rate = (accepted: number, declined: number): number | null =>
  accepted + declined === 0
    ? null
    : Math.round((accepted / (accepted + declined)) * 100) / 100;

function tally(rows: ProposalRow[]): Omit<ProposalCategoryFigures, 'category'> {
  const declinedByReason = emptyReasons();
  let accepted = 0;
  let declined = 0;
  let duplicate = 0;
  let pending = 0;

  for (const row of rows) {
    if (row.declined) {
      declined += 1;
      if (isReason(row.declined.reason))
        declinedByReason[row.declined.reason] += 1;
    } else if (row.duplicateOf) duplicate += 1;
    else if (row.issueNumber || row.started) accepted += 1;
    else pending += 1;
  }

  return {
    made: rows.length,
    accepted,
    declined,
    duplicate,
    pending,
    declinedByReason,
    acceptedRate: rate(accepted, declined),
  };
}

export function summarizeProposals(rows: ProposalRow[]): ProposalFigures {
  const categories = [...new Set(rows.map((row) => row.category))];
  const byCategory = categories
    .map((category) => ({
      category,
      ...tally(rows.filter((row) => row.category === category)),
    }))
    // the directions the owner turns down most come first
    .sort(
      (a, b) =>
        b.declined - a.declined ||
        b.made - a.made ||
        a.category.localeCompare(b.category),
    );

  return { ...tally(rows), byCategory };
}

export interface ClosedPrRow {
  prNumber: number;
  title: string;
  closedAt: Date | null;
  closeReason: string | null;
}

export interface ClosedPrView {
  prNumber: number;
  title: string;
  closedAt: string | null;
  reason: DeclineReason | null;
}

export interface ClosedFigures {
  /** Pull requests Improve opened that were closed without a merge, in the period. */
  total: number;
  /** …of which the owner said why. */
  withReason: number;
  byReason: ReasonCounts;
  /** The latest ones, newest first, for the one-click reason. */
  recent: ClosedPrView[];
}

const RECENT_CLOSED = 20;

export function summarizeClosed(
  rows: ClosedPrRow[],
  limit = RECENT_CLOSED,
): ClosedFigures {
  const byReason = emptyReasons();
  let withReason = 0;

  for (const row of rows) {
    if (isReason(row.closeReason)) {
      byReason[row.closeReason] += 1;
      withReason += 1;
    }
  }

  const recent = [...rows]
    .sort(
      (a, b) =>
        (b.closedAt?.getTime() ?? 0) - (a.closedAt?.getTime() ?? 0) ||
        b.prNumber - a.prNumber,
    )
    .slice(0, limit)
    .map((row) => ({
      prNumber: row.prNumber,
      title: row.title,
      closedAt: row.closedAt ? row.closedAt.toISOString() : null,
      reason: isReason(row.closeReason) ? row.closeReason : null,
    }));

  return { total: rows.length, withReason, byReason, recent };
}

// Fewer decisions than this say nothing about taste: the weekly message stays quiet rather than draw a conclusion from one click.
export const MIN_DECISIONS_FOR_DIGEST = 3;
// A direction is named in the message only when the owner turned down at least this many of its proposals.
const MIN_DECLINED_PER_CATEGORY = 2;

const topReason = (counts: ReasonCounts): DeclineReason | null => {
  const [reason, count] =
    (Object.entries(counts) as Array<[DeclineReason, number]>).sort(
      (a, b) => b[1] - a[1],
    )[0] ?? [];

  return reason && count > 0 ? reason : null;
};

const percent = (value: number) => `${Math.round(value * 100)} %`;

/**
 * The weekly message: which kinds of proposal the owner does not take. Null when there is nothing to say (too few decisions). Plain text, for Telegram.
 */
export function declineDigest(
  figures: ProposalFigures,
  closed: ClosedFigures,
  days: number,
): string | null {
  const decisions = figures.accepted + figures.declined + closed.total;

  if (decisions < MIN_DECISIONS_FOR_DIGEST) return null;

  const lines = [
    `📊 Improve: что вы не принимаете (за ${days} дн.)`,
    `Предложений ${figures.made}: принято ${figures.accepted}, отклонено ${figures.declined}, ждут решения ${figures.pending}${figures.acceptedRate === null ? '' : `. Из решённых вы берёте ${percent(figures.acceptedRate)}`}.`,
  ];

  const turnedDown = figures.byCategory.filter(
    (entry) => entry.declined >= MIN_DECLINED_PER_CATEGORY,
  );

  if (turnedDown.length > 0) {
    lines.push('', 'Чаще всего отклоняете:');

    for (const entry of turnedDown.slice(0, 5)) {
      const reason = topReason(entry.declinedByReason);

      lines.push(
        `• ${categoryLabel(entry.category)} — ${entry.declined} из ${entry.made}${reason ? `, чаще всего «${REASON_TEXT[reason]}»` : ''}`,
      );
    }
  }

  if (closed.total > 0) {
    const named = (
      Object.entries(closed.byReason) as Array<[DeclineReason, number]>
    )
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([reason, count]) => `«${REASON_TEXT[reason]}» ×${count}`);

    lines.push(
      '',
      `Закрыто без слияния PR: ${closed.total}${named.length ? `; причина названа у ${closed.withReason}: ${named.join(', ')}` : '; причину пока никто не назвал — выберите её на странице «Качество»'}.`,
    );
  }

  lines.push(
    '',
    'Те же причины уже уходят в следующий анализ, чтобы он не повторял отклонённое.',
  );

  return lines.join('\n');
}
