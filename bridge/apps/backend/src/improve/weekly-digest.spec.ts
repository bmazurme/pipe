import { summarizeFailures } from './failures';
import {
  type DigestOutcome,
  type DigestRun,
  weeklyDigest,
} from './weekly-digest';

const NOW = new Date('2026-12-21T07:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const run = (status: string, days = 1, kind = 'issue'): DigestRun => ({
  kind,
  status,
  createdAt: ago(days),
});
const outcome = (over: Partial<DigestOutcome> = {}): DigestOutcome => ({
  state: 'open',
  openedAt: ago(1),
  mergedAt: null,
  closedAt: null,
  costUsd: null,
  ...over,
});
const failures = (rows: Array<{ error: string; days?: number }>) =>
  summarizeFailures(
    rows.map((row, id) => ({
      id,
      kind: 'issue',
      issueNumber: id,
      model: 'sonnet',
      status: 'failed',
      error: row.error,
      createdAt: ago(row.days ?? 1),
    })),
    7,
    NOW,
  );
const input = (over: Partial<Parameters<typeof weeklyDigest>[0]> = {}) => ({
  runs: [],
  outcomes: [],
  failures: failures([]),
  days: 7,
  now: NOW,
  ...over,
});

describe('weeklyDigest', () => {
  it('is silent when nothing ran in the period', () => {
    expect(weeklyDigest(input({ runs: [run('pr_open', 20)] }))).toBeNull();
    expect(weeklyDigest(input())).toBeNull();
  });

  it('counts the runs by outcome and the failure rate', () => {
    const text = weeklyDigest(
      input({
        runs: [
          run('pr_open'),
          run('pr_updated'),
          run('no_changes'),
          run('failed'),
          run('analyzed', 2, 'analysis'),
        ],
        failures: failures([{ error: 'Проверка перед PR не прошла' }]),
      }),
    );

    expect(text).toContain(
      'Запусков 5 (из них анализов 1): PR открыто 2, без изменений 1, упало 1 (100 %)',
    );
  });

  it('counts merged and closed pull requests of the period, and what was spent', () => {
    const text = weeklyDigest(
      input({
        runs: [run('pr_open')],
        outcomes: [
          outcome({ state: 'merged', mergedAt: ago(2), costUsd: 1.5 }),
          outcome({
            state: 'merged',
            mergedAt: ago(30),
            openedAt: ago(31),
            costUsd: 9,
          }),
          outcome({ state: 'closed', closedAt: ago(3), costUsd: 0.25 }),
        ],
      }),
    );

    expect(text).toContain(
      'Слито PR: 1, закрыто без слияния: 1. Потрачено по API-цене ≈ $1.75',
    );
  });

  it('says how many pull requests wait, and how many of them for long', () => {
    const text = weeklyDigest(
      input({
        runs: [run('pr_open')],
        outcomes: [
          outcome({ openedAt: ago(1) }),
          outcome({ openedAt: ago(5) }),
          outcome({ state: 'merged', mergedAt: ago(1) }),
        ],
      }),
    );

    expect(text).toContain(
      'Ждут вашего решения: 2 PR, из них дольше 3 дн. — 1.',
    );
  });

  it('names the top causes and tells what to do about the first', () => {
    const text = weeklyDigest(
      input({
        runs: [run('failed'), run('failed'), run('failed'), run('failed')],
        failures: failures([
          { error: 'Проверка перед PR не прошла' },
          { error: 'Проверка перед PR не прошла' },
          { error: 'Claude AI usage limit reached' },
          { error: 'загадка' },
        ]),
      }),
    );

    expect(text).toContain('• Проверка перед PR не прошла — 2');
    expect(text).toContain('• Лимит или кредиты — 1');
    expect(text).toContain('ЧТО СДЕЛАТЬ: Код не прошёл lint/тесты');
    expect(text).toContain('Improve → Качество');
  });

  it('has no «what to do» block when nothing failed', () => {
    expect(weeklyDigest(input({ runs: [run('pr_open')] }))).not.toContain(
      'ЧТО СДЕЛАТЬ',
    );
  });
});
