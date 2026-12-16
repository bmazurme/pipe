import { StoredFileDirection } from '../storage/entities/stored-file.entity';
import { JobModel } from '../worker/entities/job.entity';
import { launchIssueJob } from './issue-job';

describe('launchIssueJob', () => {
  const setup = () => {
    const storage = {
      createFromBuffer: jest.fn().mockResolvedValue({ id: 7 }),
    };
    const workers = { create: jest.fn().mockResolvedValue({ id: 9 }) };
    const run = (extra: Record<string, unknown> = {}) =>
      launchIssueJob(
        { storage, workers } as never,
        {
          userId: 3,
          files: [{ path: 'a.txt', bytes: new TextEncoder().encode('hi') }],
          task: {
            number: 1,
            title: 't',
            body: 'b',
            repo: 'o/r',
            baseBranch: 'main',
          },
          baseline: {},
          fileName: 'f.zip',
          taskKey: 'k',
          model: 'sonnet' as JobModel,
          ...extra,
        } as never,
      );

    return { storage, workers, run };
  };

  it('stores an outbound issue file and creates a job without optional fields', async () => {
    const { storage, workers, run } = setup();

    await expect(run()).resolves.toEqual({
      job: { id: 9 },
      storedFileId: 7,
      reviewSkipped: null,
    });
    expect(storage.createFromBuffer).toHaveBeenCalledWith(
      3,
      expect.any(Buffer),
      'f.zip',
      {
        channel: 'issue',
        taskKey: 'k',
        direction: StoredFileDirection.Outbound,
      },
    );
    expect(workers.create).toHaveBeenCalledWith(
      3,
      {
        sourceFileId: 7,
        model: 'sonnet',
      },
      undefined,
      undefined,
    );
  });

  it('passes contextId and requiredCapability when set', async () => {
    const { workers, run } = setup();

    await run({ contextId: 5, requiredCapability: 'fusion' });
    expect(workers.create).toHaveBeenCalledWith(
      3,
      {
        sourceFileId: 7,
        model: 'sonnet',
        contextId: 5,
        requiredCapability: 'fusion',
      },
      undefined,
      undefined,
    );
  });

  describe('the check by a second model', () => {
    it('hands the reviewer to the job, with a stored key for a custom one', async () => {
      const { workers, run } = setup();

      await run({ reviewModel: 'deepseek' });
      await run({ reviewModel: 'custom:8' });

      expect(workers.create).toHaveBeenNthCalledWith(
        1,
        3,
        { sourceFileId: 7, model: 'sonnet', reviewModel: 'deepseek' },
        undefined,
        undefined,
      );
      expect(workers.create).toHaveBeenNthCalledWith(
        2,
        3,
        {
          sourceFileId: 7,
          model: 'sonnet',
          reviewModel: 'custom',
          reviewProviderCredentialId: 8,
        },
        undefined,
        undefined,
      );
    });

    it('runs the job unchecked, and says why, when the reviewer is the very model doing the task', async () => {
      const { workers, run } = setup();

      const launched = await run({ reviewModel: 'sonnet' });

      expect(workers.create).toHaveBeenCalledWith(
        3,
        { sourceFileId: 7, model: 'sonnet' },
        undefined,
        undefined,
      );
      expect(launched.reviewSkipped).toMatch(/другая модель/);
    });

    it('no reviewer asked, no field sent', async () => {
      const { workers, run } = setup();

      await run({ reviewModel: null });
      await run({ reviewModel: '' });

      for (const [, dto] of workers.create.mock.calls) {
        expect(dto).not.toHaveProperty('reviewModel');
      }
    });
  });

  it('makes a custom model\'s job with the key stored in the run, and no "custom:" string', async () => {
    const { workers, run } = setup();

    await run({ model: 'custom:12' });

    expect(workers.create).toHaveBeenCalledWith(
      3,
      {
        sourceFileId: 7,
        model: 'custom',
        providerCredentialId: 12,
      },
      undefined,
      undefined,
    );
  });
});
