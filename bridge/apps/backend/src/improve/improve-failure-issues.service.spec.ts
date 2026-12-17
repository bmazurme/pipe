import { summarizeFailures } from './failures';
import { failureIssueTitle } from './failure-issues';
import { ImproveFailureIssuesService } from './improve-failure-issues.service';

const NOW = new Date('2026-12-21T07:00:00Z');
const CHECK = 'Проверка перед PR не прошла: lint';

const view = (n: number, error = CHECK) =>
  summarizeFailures(
    Array.from({ length: n }, (_, id) => ({
      id,
      kind: 'issue',
      issueNumber: id,
      model: 'sonnet',
      status: 'failed',
      error,
      createdAt: new Date(NOW.getTime() - 86_400_000),
    })),
    7,
    NOW,
  );

function make(
  options: {
    owners?: Array<{
      userId: number;
      failureIssuesFiledAt?: Record<string, string> | null;
    }>;
    failures?: ReturnType<typeof view>;
    openIssues?: string[];
    ready?: boolean;
    createError?: Error;
  } = {},
) {
  const settings = {
    find: jest.fn().mockResolvedValue(options.owners ?? [{ userId: 1 }]),
    update: jest.fn().mockResolvedValue(undefined),
  };
  const quality = {
    failures: jest.fn().mockResolvedValue(options.failures ?? view(3)),
  };
  const github = {
    isReady: jest.fn().mockReturnValue(options.ready ?? true),
    listOpenIssues: jest
      .fn()
      .mockResolvedValue(
        (options.openIssues ?? []).map((title) => ({ title })),
      ),
    createIssue: jest.fn().mockImplementation(async () => {
      if (options.createError) throw options.createError;

      return { number: 9, htmlUrl: 'u', missingLabels: [] };
    }),
  };
  const service = new ImproveFailureIssuesService(
    settings as never,
    quality as never,
    github as never,
  );

  return { service, settings, quality, github };
}

describe('ImproveFailureIssuesService', () => {
  it('files a diagnosis issue for a repeating cause, without the loop label, and remembers when', async () => {
    const { service, github, settings } = make();

    await expect(service.sweep(NOW)).resolves.toBe(1);

    const input = github.createIssue.mock.calls[0][0];

    expect(input.title).toBe('[Improve: сбои] Проверка перед PR не прошла');
    expect(input.labels).toEqual(['improve-diagnosis']);
    expect(input.labels).not.toContain('loop');
    expect(settings.update).toHaveBeenCalledWith(
      { userId: 1 },
      { failureIssuesFiledAt: { check: NOW.toISOString() } },
    );
  });

  it('asks only owners who switched it on, and does nothing without GitHub', async () => {
    const { service, github, settings } = make({ ready: false });

    expect(await service.sweep(NOW)).toBe(0);
    expect(settings.find).not.toHaveBeenCalled();
    expect(github.createIssue).not.toHaveBeenCalled();

    const on = make();

    await on.service.sweep(NOW);
    expect(on.settings.find).toHaveBeenCalledWith({
      where: { autoFileFailureIssues: true },
    });
  });

  it('does not even ask GitHub when nothing repeats', async () => {
    const { service, github } = make({ failures: view(2) });

    expect(await service.sweep(NOW)).toBe(0);
    expect(github.listOpenIssues).not.toHaveBeenCalled();
  });

  it('does not file a cause that has an open issue or was filed lately', async () => {
    const title = failureIssueTitle({ label: 'Проверка перед PR не прошла' });
    const open = make({ openIssues: [title] });

    expect(await open.service.sweep(NOW)).toBe(0);

    const lately = make({
      owners: [
        {
          userId: 1,
          failureIssuesFiledAt: {
            check: new Date(NOW.getTime() - 3 * 86_400_000).toISOString(),
          },
        },
      ],
    });

    expect(await lately.service.sweep(NOW)).toBe(0);
    expect(lately.github.createIssue).not.toHaveBeenCalled();
  });

  it('files at most two per pass', async () => {
    const failures = summarizeFailures(
      [
        ...Array.from({ length: 3 }, (_, i) => ({
          id: i,
          kind: 'issue',
          issueNumber: i,
          model: 'm',
          status: 'failed',
          error: CHECK,
          createdAt: new Date(NOW.getTime() - 3_600_000),
        })),
        ...Array.from({ length: 3 }, (_, i) => ({
          id: 10 + i,
          kind: 'issue',
          issueNumber: i,
          model: 'm',
          status: 'failed',
          error: 'Claude AI usage limit reached',
          createdAt: new Date(NOW.getTime() - 3_600_000),
        })),
        ...Array.from({ length: 3 }, (_, i) => ({
          id: 20 + i,
          kind: 'issue',
          issueNumber: i,
          model: 'm',
          status: 'failed',
          error: 'Слишком большой результат',
          createdAt: new Date(NOW.getTime() - 3_600_000),
        })),
      ],
      7,
      NOW,
    );
    const { service, github } = make({ failures });

    expect(await service.sweep(NOW)).toBe(2);
    expect(github.createIssue).toHaveBeenCalledTimes(2);
  });

  it('survives GitHub refusing, and tries again on the next pass', async () => {
    const { service, settings } = make({ createError: new Error('403') });

    await expect(service.sweep(NOW)).resolves.toBe(0);
    expect(settings.update).not.toHaveBeenCalled();
  });
});
