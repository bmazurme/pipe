import {
  declineDigest,
  emptyReasons,
  MIN_DECISIONS_FOR_DIGEST,
  type ProposalRow,
  summarizeClosed,
  summarizeProposals,
} from './proposal-stats';

const row = (
  category: string,
  extra: Partial<ProposalRow> = {},
): ProposalRow => ({ category, ...extra });
const declined = (category: string, reason: string): ProposalRow =>
  row(category, { declined: { reason } });

describe('summarizeProposals', () => {
  it('counts what happened to each proposal, once, and the share the owner wanted', () => {
    const figures = summarizeProposals([
      row('security', { issueNumber: 10 }),
      row('security', { started: true }),
      declined('security', 'too-small'),
      declined('security', 'wrong'),
      row('security', { duplicateOf: 3 }),
      row('security'),
    ]);

    expect(figures).toMatchObject({
      made: 6,
      accepted: 2,
      declined: 2,
      duplicate: 1,
      pending: 1,
    });
    expect(figures.declinedByReason).toEqual({
      ...emptyReasons(),
      'too-small': 1,
      wrong: 1,
    });
    expect(figures.acceptedRate).toBe(0.5);
  });

  it('a declined proposal that also carries an issue number counts as declined, not accepted (the decline wins)', () => {
    expect(
      summarizeProposals([
        { category: 'x', issueNumber: 1, declined: { reason: 'wrong' } },
      ]),
    ).toMatchObject({ accepted: 0, declined: 1 });
  });

  it('says nothing about taste when nothing was decided', () => {
    expect(summarizeProposals([row('a'), row('b')]).acceptedRate).toBeNull();
    expect(summarizeProposals([]).byCategory).toEqual([]);
  });

  it('groups by direction and puts the one turned down most first', () => {
    const figures = summarizeProposals([
      declined('perf', 'too-small'),
      row('security', { issueNumber: 1 }),
      declined('security', 'wrong'),
      declined('security', 'wrong'),
      declined('security', 'not-now'),
    ]);

    expect(figures.byCategory.map((entry) => entry.category)).toEqual([
      'security',
      'perf',
    ]);
    expect(figures.byCategory[0]).toMatchObject({
      made: 4,
      accepted: 1,
      declined: 3,
      acceptedRate: 0.25,
    });
    expect(figures.byCategory[0].declinedByReason).toEqual({
      ...emptyReasons(),
      wrong: 2,
      'not-now': 1,
    });
  });

  it('counts a reason it does not know as a decline, without inventing a bucket for it', () => {
    const figures = summarizeProposals([declined('a', 'something-new')]);

    expect(figures.declined).toBe(1);
    expect(
      Object.values(figures.declinedByReason).reduce(
        (sum, count) => sum + count,
        0,
      ),
    ).toBe(0);
  });
});

describe('summarizeClosed', () => {
  const closed = (
    prNumber: number,
    day: number | null,
    closeReason: string | null,
  ) => ({
    prNumber,
    title: `PR ${prNumber}`,
    closedAt:
      day === null
        ? null
        : new Date(`2026-11-${String(day).padStart(2, '0')}T10:00:00Z`),
    closeReason,
  });

  it('counts the named reasons and lists the latest first, those without a date last', () => {
    const figures = summarizeClosed([
      closed(1, 3, 'wrong'),
      closed(2, 20, null),
      closed(3, 10, 'wrong'),
      closed(4, null, 'duplicate'),
      closed(5, 12, 'bogus'),
    ]);

    expect(figures.total).toBe(5);
    expect(figures.withReason).toBe(3);
    expect(figures.byReason).toEqual({
      ...emptyReasons(),
      wrong: 2,
      duplicate: 1,
    });
    expect(figures.recent.map((entry) => entry.prNumber)).toEqual([
      2, 5, 3, 1, 4,
    ]);
    expect(figures.recent[0]).toEqual({
      prNumber: 2,
      title: 'PR 2',
      closedAt: '2026-11-20T10:00:00.000Z',
      reason: null,
    });
    expect(figures.recent[1].reason).toBeNull(); // an unknown stored reason shows as «not named»
  });

  it('keeps only the latest few for the list, but counts all of them', () => {
    const rows = Array.from({ length: 30 }, (_, index) =>
      closed(index + 1, (index % 28) + 1, null),
    );
    const figures = summarizeClosed(rows, 5);

    expect(figures.total).toBe(30);
    expect(figures.recent).toHaveLength(5);
  });
});

describe('declineDigest', () => {
  const none = summarizeClosed([]);

  it('stays quiet when there are too few decisions to say anything', () => {
    const figures = summarizeProposals([
      declined('security', 'wrong'),
      row('security', { issueNumber: 1 }),
    ]);

    expect(figures.accepted + figures.declined).toBeLessThan(
      MIN_DECISIONS_FOR_DIGEST,
    );
    expect(declineDigest(figures, none, 28)).toBeNull();
  });

  it('names the directions turned down at least twice, with the commonest reason, and the share taken', () => {
    const figures = summarizeProposals([
      declined('security', 'too-small'),
      declined('security', 'too-small'),
      declined('security', 'wrong'),
      row('security', { issueNumber: 1 }),
      declined('performance', 'not-now'),
      row('performance', { issueNumber: 2 }),
      row('performance'),
    ]);
    const text = declineDigest(figures, none, 28) as string;

    expect(text).toContain('за 28 дн.');
    expect(text).toContain(
      'Предложений 7: принято 2, отклонено 4, ждут решения 1. Из решённых вы берёте 33 %',
    );
    expect(text).toMatch(
      /• .*Безопасность.* — 3 из 4, чаще всего «слишком мелко»/,
    );
    expect(text).not.toMatch(/Производительность.*— 1 из/); // one decline is not a pattern
    expect(text).toContain('Те же причины уже уходят в следующий анализ');
  });

  it('says how the closed pull requests were explained, or asks for it', () => {
    const figures = summarizeProposals([
      row('a', { issueNumber: 1 }),
      row('a', { issueNumber: 2 }),
      row('a', { issueNumber: 3 }),
    ]);
    const closed = summarizeClosed([
      { prNumber: 1, title: 'a', closedAt: new Date(), closeReason: 'wrong' },
      { prNumber: 2, title: 'b', closedAt: new Date(), closeReason: 'wrong' },
      { prNumber: 3, title: 'c', closedAt: new Date(), closeReason: null },
    ]);

    expect(declineDigest(figures, closed, 28)).toContain(
      'Закрыто без слияния PR: 3; причина названа у 2: «неверно» ×2.',
    );

    const unexplained = summarizeClosed(
      [1, 2, 3].map((prNumber) => ({
        prNumber,
        title: 't',
        closedAt: new Date(),
        closeReason: null,
      })),
    );

    expect(declineDigest(figures, unexplained, 28)).toContain(
      'причину пока никто не назвал',
    );
  });

  it('closed pull requests alone are enough decisions to report', () => {
    const closed = summarizeClosed(
      [1, 2, 3].map((prNumber) => ({
        prNumber,
        title: 't',
        closedAt: new Date(),
        closeReason: 'duplicate',
      })),
    );

    expect(declineDigest(summarizeProposals([]), closed, 28)).toContain(
      '«дубликат» ×3',
    );
  });
});
