import { FactSourcesService } from './fact-sources.service';
import type { FactSource } from './fact-source';
import {
  ChannelsSource,
  ClaudeLimitsSource,
  ClusterStateSource,
  RepoStateSource,
} from './sources';

const source = (
  id: string,
  wants: (task: string) => boolean,
  describe: () => Promise<string>,
): FactSource & { describe: jest.Mock } => ({
  id,
  wants,
  describe: jest.fn(describe),
});

function build(sources: FactSource[]) {
  const [a, b, c, d] = sources;
  const service = new FactSourcesService(
    a as ChannelsSource,
    b as RepoStateSource,
    c as ClaudeLimitsSource,
    d as ClusterStateSource,
  );

  return service;
}

const quiet = () =>
  source(
    'quiet',
    () => false,
    async () => 'never',
  );

describe('FactSourcesService', () => {
  it('asks only the sources the task calls for, and joins what they say', async () => {
    const repo = source(
      'repo-state',
      (task) => task.includes('CI'),
      async () => 'REPO BLOCK',
    );
    const limits = source(
      'claude-limits',
      (task) => task.includes('лимит'),
      async () => 'LIMITS BLOCK',
    );
    const idle = quiet();
    const service = build([idle, repo, limits, quiet()]);

    const text = await service.describeFor(1, 'что с CI');

    expect(text).toContain('REPO BLOCK');
    expect(text).not.toContain('LIMITS BLOCK');
    expect(repo.describe).toHaveBeenCalledWith({ userId: 1, task: 'что с CI' });
    expect(limits.describe).not.toHaveBeenCalled();
    expect(idle.describe).not.toHaveBeenCalled();
    expect(service.wanted('что с CI и лимит')).toEqual([
      'repo-state',
      'claude-limits',
    ]);
  });

  it('is empty when no source is called for', async () => {
    const service = build([quiet(), quiet(), quiet(), quiet()]);

    await expect(service.describeFor(1, 'просто задача')).resolves.toBe('');
  });

  it('a source that fails is left out, the others still speak, and nothing is thrown', async () => {
    const broken = source(
      'repo-state',
      () => true,
      async () => {
        throw new Error('GitHub 500');
      },
    );
    const fine = source(
      'claude-limits',
      () => true,
      async () => 'LIMITS BLOCK',
    );
    const service = build([quiet(), broken, fine, quiet()]);

    const text = await service.describeFor(1, 'x');

    expect(text).toContain('LIMITS BLOCK');
    expect(text).not.toContain('GitHub 500');
  });

  it('a source that is too slow is dropped instead of delaying the run', async () => {
    const slow = source(
      'repo-state',
      () => true,
      () => new Promise<string>(() => undefined),
    );
    const fine = source(
      'claude-limits',
      () => true,
      async () => 'LIMITS BLOCK',
    );
    const service = build([quiet(), slow, fine, quiet()]);

    service.timeoutMs = 20;

    await expect(service.describeFor(1, 'x')).resolves.toContain(
      'LIMITS BLOCK',
    );
  });

  it('a source whose wants() throws counts as «not wanted»', async () => {
    const odd = source(
      'repo-state',
      () => {
        throw new Error('bad regexp');
      },
      async () => 'never',
    );
    const service = build([quiet(), odd, quiet(), quiet()]);

    await expect(service.describeFor(1, 'x')).resolves.toBe('');
    expect(service.wanted('x')).toEqual([]);
  });
});
