import { summarizeFailures } from './failures';
import {
  failureIssueBody,
  failureIssueTitle,
  pickCausesToFile,
  REFILE_AFTER_DAYS,
} from './failure-issues';

const NOW = new Date('2026-12-21T07:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const CHECK = 'Проверка перед PR не прошла: lint';

const view = (rows: Array<{ error: string; days?: number }>) =>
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
const times = (n: number, error: string, days = 1) =>
  Array.from({ length: n }, () => ({ error, days }));
const pick = (
  failures: ReturnType<typeof view>,
  over: Partial<Parameters<typeof pickCausesToFile>[0]> = {},
) =>
  pickCausesToFile({
    failures,
    filedAt: {},
    openTitles: new Set(),
    now: NOW,
    ...over,
  }).map((entry) => entry.category);

describe('pickCausesToFile', () => {
  it('picks a cause that repeated three times in the week', () => {
    expect(pick(view(times(3, CHECK)))).toEqual(['check']);
  });

  it('does not pick one that repeated less, or only long ago', () => {
    expect(pick(view(times(2, CHECK)))).toEqual([]);
    expect(pick(view(times(5, CHECK, 20)))).toEqual([]);
  });

  it('never picks a provider’s bad moment or an unrecognised error', () => {
    expect(
      pick(
        view([
          ...times(4, 'API Error: 529 overloaded_error'),
          ...times(4, 'загадка'),
        ]),
      ),
    ).toEqual([]);
  });

  it('skips a cause that already has an open issue, whatever else', () => {
    const failures = view([
      ...times(3, CHECK),
      ...times(3, 'Claude AI usage limit reached'),
    ]);
    const open = new Set([
      failureIssueTitle(
        failures.categories.find((c) => c.category === 'check')!,
      ),
    ]);

    expect(pick(failures, { openTitles: open })).toEqual(['limit']);
  });

  it('files a cause again only after the cool-down', () => {
    const failures = view(times(3, CHECK));

    expect(
      pick(failures, {
        filedAt: { check: ago(REFILE_AFTER_DAYS - 1).toISOString() },
      }),
    ).toEqual([]);
    expect(
      pick(failures, {
        filedAt: { check: ago(REFILE_AFTER_DAYS + 1).toISOString() },
      }),
    ).toEqual(['check']);
    expect(pick(failures, { filedAt: { check: 'garbage' } })).toEqual([
      'check',
    ]);
  });
});

describe('failureIssueBody', () => {
  it('says what repeats, what to do, gives examples and says it is not a task for Improve', () => {
    const failures = view(times(3, CHECK));
    const entry = failures.categories[0];
    const body = failureIssueBody(entry, failures);

    expect(failureIssueTitle(entry)).toBe(
      '[Improve: сбои] Проверка перед PR не прошла',
    );
    expect(body).toContain('**3 раз за 7 дней**');
    expect(body).toContain('**Что делать.**');
    expect(body).toContain('запуск #');
    expect(body).toContain('ярлыка `loop` у неё нет');
  });

  it('keeps a long or backtick-laden error to one short code span', () => {
    const failures = view(
      times(3, `Проверка перед PR не прошла: \`x\`\n${'y'.repeat(500)}`),
    );
    const body = failureIssueBody(failures.categories[0], failures);
    const example = body
      .split('\n')
      .find((line) => line.startsWith('- запуск'))!;

    expect(example.length).toBeLessThan(260);
    expect(example.match(/`/g)).toHaveLength(2);
  });
});
