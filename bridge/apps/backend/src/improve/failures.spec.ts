import {
  classifyFailure,
  type FailureRunRow,
  REPEAT_THRESHOLD,
  summarizeFailures,
} from './failures';
import { PREPARE_ABANDONED_ERROR } from './improve-shared';
import {
  LOST_MESSAGE,
  SHUTDOWN_FAILURE_MESSAGE,
} from '../worker/infra-failure';

const NOW = new Date('2026-12-17T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

let nextId = 1;
const run = (over: Partial<FailureRunRow> = {}): FailureRunRow => ({
  id: nextId++,
  kind: 'issue',
  issueNumber: 10,
  model: 'sonnet',
  status: 'failed',
  error: 'что-то странное',
  createdAt: daysAgo(1),
  ...over,
});

describe('classifyFailure', () => {
  it.each([
    [SHUTDOWN_FAILURE_MESSAGE, 'infra'],
    [LOST_MESSAGE, 'infra'],
    [
      'Публикация прервана (bridge перезапускался); запустите задачу заново',
      'infra',
    ],
    [PREPARE_ABANDONED_ERROR, 'prepare'],
    ['Resource not accessible by personal access token', 'github-rights'],
    ['Claude AI usage limit reached|1760000000', 'limit'],
    ['Your credit balance is too low', 'limit'],
    ['Failed to authenticate. API Error: 401', 'auth'],
    ['API Error: 529 {"type":"overloaded_error"}', 'provider'],
    ['API Error: 500 internal', 'provider'],
    ['Проверка перед PR не прошла: lint', 'check'],
    ['Слишком много изменённых файлов: 120', 'size'],
    ['Слишком большой результат', 'size'],
    ['У задачи worker нет результата', 'no-result'],
    ['не знаю что', 'other'],
    [null, 'other'],
  ])('%s → %s', (error, expected) => {
    expect(classifyFailure({ error })).toBe(expected);
  });

  it('puts a rate limit above the provider class (a retry would not help)', () => {
    expect(classifyFailure({ error: 'API Error: 529 rate limit' })).toBe(
      'limit',
    );
  });
});

describe('summarizeFailures', () => {
  it('counts failures by cause with shares, newest examples first and a failure rate', () => {
    const view = summarizeFailures(
      [
        run({ error: LOST_MESSAGE, createdAt: daysAgo(3) }),
        run({ error: LOST_MESSAGE, createdAt: daysAgo(1) }),
        run({ error: 'Проверка перед PR не прошла: x' }),
        run({ status: 'pr_open', error: null }),
      ],
      30,
      NOW,
    );

    expect(view).toMatchObject({
      days: 30,
      runs: 4,
      failed: 3,
      failureRate: 0.75,
    });
    expect(view.categories.map((c) => [c.category, c.count])).toEqual([
      ['infra', 2],
      ['check', 1],
    ]);
    expect(view.categories[0].share).toBeCloseTo(2 / 3);
    expect(view.categories[0].examples.map((e) => e.at)).toEqual([
      daysAgo(1).toISOString(),
      daysAgo(3).toISOString(),
    ]);
  });

  it('ignores runs outside the period and has no rate when there are no runs', () => {
    const empty = summarizeFailures([run({ createdAt: daysAgo(60) })], 30, NOW);

    expect(empty).toMatchObject({
      runs: 0,
      failed: 0,
      failureRate: null,
      categories: [],
    });
  });

  it('keeps at most three examples and shortens a long error', () => {
    const view = summarizeFailures(
      Array.from({ length: 5 }, () =>
        run({ error: `Проверка перед PR не прошла: ${'x'.repeat(1000)}` }),
      ),
      30,
      NOW,
    );

    expect(view.categories[0].examples).toHaveLength(3);
    expect(view.categories[0].examples[0].error.length).toBeLessThanOrEqual(
      301,
    );
  });

  it('counts failures per model including successful runs', () => {
    const view = summarizeFailures(
      [
        run({ model: 'haiku' }),
        run({ model: 'haiku', status: 'pr_open', error: null }),
        run({ model: 'sonnet', status: 'pr_open', error: null }),
      ],
      30,
      NOW,
    );

    expect(view.byModel).toEqual([
      { model: 'haiku', runs: 2, failed: 1, failureRate: 0.5 },
      { model: 'sonnet', runs: 1, failed: 0, failureRate: 0 },
    ]);
  });

  it('flags a cause that repeated in the last 7 days, but not an old pile-up or an unknown cause', () => {
    const recent = Array.from({ length: REPEAT_THRESHOLD }, (_, i) =>
      run({ error: 'Проверка перед PR не прошла', createdAt: daysAgo(i) }),
    );
    const old = Array.from({ length: 5 }, () =>
      run({ error: LOST_MESSAGE, createdAt: daysAgo(20) }),
    );
    const unknown = Array.from({ length: 5 }, () => run({ error: 'загадка' }));
    const view = summarizeFailures([...recent, ...old, ...unknown], 30, NOW);

    expect(view.repeating).toHaveLength(1);
    expect(view.repeating[0]).toContain('Проверка перед PR не прошла');
  });
});
