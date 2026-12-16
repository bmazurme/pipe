import {
  ChannelsSource,
  ClaudeLimitsSource,
  ClusterStateSource,
  RepoStateSource,
} from './sources';

describe('ChannelsSource', () => {
  it('wants a task only when it names a public channel, and reads through the channel reader', async () => {
    const describeFor = jest.fn(async () => 'CHANNELS');
    const source = new ChannelsSource({ describeFor } as never);

    expect(source.wants('задача без ссылок')).toBe(false);
    expect(source.wants('смотри https://www.youtube.com/@Ntlstl')).toBe(true);
    await expect(source.describe({ userId: 3, task: 't' })).resolves.toBe(
      'CHANNELS',
    );
    expect(describeFor).toHaveBeenCalledWith(3, 't');
  });
});

describe('RepoStateSource', () => {
  const github = (over: Record<string, unknown> = {}) => ({
    isConfigured: () => true,
    repoName: () => 'o/r',
    baseBranch: () => 'main',
    getBranchSha: jest.fn(async () => 'basesha'),
    listOpenPulls: jest.fn(async () => [
      {
        number: 7,
        title: 'Fix',
        draft: false,
        headSha: 'sha7',
        labels: ['risk:low'],
        updatedAt: '',
      },
      {
        number: 8,
        title: 'Other',
        draft: true,
        headSha: 'sha8',
        labels: [],
        updatedAt: '',
      },
    ]),
    ciState: jest.fn(async (sha: string) =>
      sha === 'sha8'
        ? Promise.reject(new Error('boom'))
        : sha === 'sha7'
          ? 'failure'
          : 'success',
    ),
    ...over,
  });

  it('reads CI of main and of every open pull request; one it could not read is shown as such', async () => {
    const text = await new RepoStateSource(github() as never).describe();

    expect(text).toContain('Ветка main: CI зелёный');
    expect(text).toContain('#7 «Fix» — CI красный, risk:low');
    expect(text).toContain('#8 «Other» — CI не прочитан, черновик');
  });

  it('says plainly that GitHub is not connected, without calling it', async () => {
    const api = github({ isConfigured: () => false });
    const text = await new RepoStateSource(api as never).describe();

    expect(text).toContain('bridge не подключён к GitHub');
    expect(api.listOpenPulls).not.toHaveBeenCalled();
  });

  it('still reports the pull requests when the base branch cannot be read', async () => {
    const api = github({
      getBranchSha: jest.fn(async () => Promise.reject(new Error('404'))),
    });
    const text = await new RepoStateSource(api as never).describe();

    expect(text).toContain('состояние CI прочитать не удалось');
    expect(text).toContain('#7');
  });
});

describe('ClaudeLimitsSource', () => {
  it('describes the account’s tokens with the week’s usage, and never touches the token value', async () => {
    const credentials = {
      findAllByUser: jest.fn(async () => [
        {
          id: 5,
          name: 'personal',
          token: 'SECRET-TOKEN',
          authFailedAt: null,
          limits: {
            status: 'allowed',
            isUsingOverage: false,
            windows: { five_hour: { utilization: 0.1, resetsAt: null } },
            reportedAt: new Date().toISOString(),
          },
        },
      ]),
      recentUsage: jest.fn(
        async () => new Map([[5, { runs: 2, costUsd: 1, tokens: 10 }]]),
      ),
    };
    const text = await new ClaudeLimitsSource(credentials as never).describe({
      userId: 4,
      task: 'лимиты Claude',
    });

    expect(credentials.findAllByUser).toHaveBeenCalledWith(4);
    expect(text).toContain('«personal»: лимит не достигнут');
    expect(text).toContain('за 7 дней: 2 запусков');
    expect(text).not.toContain('SECRET-TOKEN');
  });
});

describe('ClusterStateSource', () => {
  it('puts the boards, the releases and the backup in one block', async () => {
    const source = new ClusterStateSource(
      {
        getStatus: async () => ({
          nodes: [
            {
              hostname: 'ubuntu-white',
              label: 'white',
              state: 'ready',
              availability: 'active',
            },
          ],
        }),
      } as never,
      {
        latest: jest.fn(async () => [
          {
            sha: 'abcdef123',
            previousSha: null,
            result: 'deployed',
            detail: null,
            prNumbers: [1],
            at: '2026-12-01T10:00:00.000Z',
          },
        ]),
      } as never,
      {
        getStatus: async () => ({
          configured: true,
          lastBackupAt: new Date().toISOString(),
          rawBytes: null,
        }),
      } as never,
    );
    const text = await source.describe();

    expect(text).toContain('white — работает');
    expect(text).toContain('abcdef1 — выкачен');
    expect(text).toContain('Бэкап базы: последняя копия');
  });
});
