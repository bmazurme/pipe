import { ConflictException } from '@nestjs/common';
import { strToU8, zipSync } from 'fflate';

import { TelegramCallbackRegistry } from '../loop/telegram-callbacks';
import { JobStatus } from '../worker/entities/job.entity';
import { ImproveRunStatus } from './entities/improve-run.entity';
import { ImproveService } from './improve.service';

// A13: a large task is planned first; the plan waits for the owner's yes, and only then is the work done by it.
const ISSUE = {
  number: 7,
  title: 'Add export',
  body: 'Export the report.',
  state: 'open',
  isPull: false,
  labels: [],
  htmlUrl: 'u',
  createdAt: '',
};

const PLAN_JSON = JSON.stringify({
  summary: 'Add the endpoint and the page.',
  steps: [
    { title: 'Add the endpoint', files: ['a.ts'], check: 'a.spec.ts passes' },
    { title: 'Add the page', files: ['b.tsx'], check: 'the page lists rows' },
  ],
  risks: ['The route name is a guess'],
});

function setup(
  options: {
    planOn?: boolean;
    tier?: number | null;
    planFile?: string | null;
  } = {},
) {
  const runs = {
    create: jest.fn((row: object) => ({ id: 4, ...row })),
    save: jest.fn(async (row: object) => ({ id: 4, ...row })),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
  };
  const github = {
    isReady: jest.fn().mockReturnValue(true),
    getIssue: jest.fn().mockResolvedValue(ISSUE),
  };
  const handoff = {
    prepareSnapshot: jest
      .fn()
      .mockResolvedValue({ baseSha: 'base', files: [], baseline: {} }),
    tierOf: jest
      .fn()
      .mockResolvedValue(options.tier === undefined ? 3 : options.tier),
    handToWorker: jest.fn().mockResolvedValue({
      job: { id: 500 },
      baseSha: 'base',
      baseline: {},
      fileCount: 3,
      model: 'sonnet',
      routing: null,
    }),
  };
  const workers = {
    cancel: jest.fn().mockResolvedValue(undefined),
    findStatuses: jest.fn().mockResolvedValue([]),
    findRetriesOf: jest.fn().mockResolvedValue(new Map()),
  };
  const parcel = Buffer.from(
    zipSync({
      '__sync_manifest__.json': strToU8('{}'),
      ...(options.planFile === null
        ? {}
        : { 'PIPE_PLAN.json': strToU8(options.planFile ?? PLAN_JSON) }),
    }),
  );
  const storage = {
    findOwned: jest.fn().mockResolvedValue({ id: 9 }),
    readBytes: jest.fn().mockResolvedValue(parcel),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const notifier = {
    send: jest.fn().mockResolvedValue(true),
    sendWithButtons: jest.fn().mockResolvedValue(true),
  };
  const publisher = { finish: jest.fn().mockResolvedValue(undefined) };
  const settingsRepo = {
    findOne: jest
      .fn()
      .mockResolvedValue(
        options.planOn
          ? { planBeforeRun: true, clarifyBeforeRun: 'off' }
          : null,
      ),
  };
  const callbacks = new TelegramCallbackRegistry();
  const service = new ImproveService(
    runs as never,
    github as never,
    {} as never,
    storage as never,
    workers as never,
    notifier as never,
    { query: jest.fn() } as never,
    { record: jest.fn() } as never,
    {} as never,
    publisher as never,
    handoff as never,
    settingsRepo as never,
    { forJob: jest.fn().mockResolvedValue([]) } as never,
    callbacks,
  );

  return {
    service,
    runs,
    github,
    handoff,
    workers,
    storage,
    notifier,
    publisher,
    callbacks,
  };
}

const prepare = (service: ImproveService, r: object) =>
  (
    service as unknown as {
      prepareRun: (r: object, i: object, c: null) => Promise<void>;
    }
  ).prepareRun(r, ISSUE, null);
const run = (over: object = {}) => ({
  id: 4,
  userId: 3,
  kind: 'issue',
  issueNumber: 7,
  issueTitle: 'Add export',
  model: 'sonnet',
  trigger: 'manual',
  status: ImproveRunStatus.Preparing,
  jobId: null,
  contextId: null,
  plan: null,
  ...over,
});
const task = (handoff: { handToWorker: jest.Mock }, call = 0) =>
  handoff.handToWorker.mock.calls[call][2] as { body: string };
const planningJob = (over: object = {}) => ({
  id: 500,
  userId: 3,
  status: JobStatus.Succeeded,
  resultFileId: 9,
  ...over,
});
const advance = (service: ImproveService, r: object, job: object) =>
  (
    service as unknown as {
      advanceOne: (r: object, j: object) => Promise<void>;
    }
  ).advanceOne(r, job);

describe('ImproveService: planning a large task (A13)', () => {
  describe('whether to plan', () => {
    it('goes straight to the work when it is off (the default), without even asking for the size', async () => {
      const { service, handoff } = setup();

      await prepare(service, run());

      expect(handoff.tierOf).not.toHaveBeenCalled();
      expect(handoff.handToWorker).toHaveBeenCalledTimes(1);
      expect(task(handoff).body).not.toContain('Plan this task BEFORE');
    });

    it('plans a task of tier 3 first: a planner job that only reads, on Sonnet, with the run waiting on it', async () => {
      const { service, handoff, runs } = setup({ planOn: true, tier: 3 });

      await prepare(service, run());

      expect(handoff.tierOf).toHaveBeenCalledWith(3, {
        title: 'Add export',
        body: 'Export the report.',
      });
      expect(handoff.handToWorker).toHaveBeenCalledTimes(1);

      const call = handoff.handToWorker.mock.calls[0];

      expect(call[1]).toBe('sonnet');
      expect(task(handoff).body).toContain(
        'Plan this task BEFORE anyone does it',
      );
      expect(call[8]).toBe(false);
      expect(runs.update).toHaveBeenCalledWith(
        { id: 4, status: expect.anything() },
        expect.objectContaining({
          status: ImproveRunStatus.Planning,
          jobId: 500,
          plan: { clarifications: '', tier: 3 },
        }),
      );
    });

    it.each([
      ['a small task', { tier: 2 }, 'manual'],
      ['a task with no size', { tier: null }, 'manual'],
    ])('does not plan %s', async (_name, options, trigger) => {
      const { service, handoff } = setup({ planOn: true, ...options });

      await prepare(service, run({ trigger }));

      expect(handoff.handToWorker).toHaveBeenCalledTimes(1);
      expect(task(handoff).body).not.toContain('Plan this task BEFORE');
    });

    it('does not plan a CI repair, a chat fix or a conflict redo, and does not ask for their size', async () => {
      for (const trigger of ['ci', 'chat', 'conflict', 'escalation']) {
        const { service, handoff } = setup({ planOn: true, tier: 4 });

        await prepare(service, run({ trigger }));

        expect(handoff.tierOf).not.toHaveBeenCalled();
        expect(task(handoff).body).not.toContain('Plan this task BEFORE');
      }
    });

    it('goes on to the work when the planner cannot be started', async () => {
      const { service, handoff } = setup({ planOn: true, tier: 4 });

      handoff.handToWorker.mockRejectedValueOnce(new Error('no worker'));
      await prepare(service, run());

      expect(handoff.handToWorker).toHaveBeenCalledTimes(2);
      expect(task(handoff, 1).body).not.toContain('Plan this task BEFORE');
    });
  });

  describe('when the planner is done', () => {
    const planning = () =>
      run({
        status: ImproveRunStatus.Planning,
        jobId: 500,
        plan: {
          clarifications: "\n## The owner's answers\n- Q: a\n  A: b",
          tier: 3,
        },
      });

    it('a plan → the run waits, and the owner gets it in Telegram with a yes and a no', async () => {
      const { service, runs, notifier, storage, handoff } = setup({
        planOn: true,
      });

      await advance(service, planning(), planningJob());

      expect(runs.update).toHaveBeenCalledWith(
        { id: 4, status: ImproveRunStatus.Preparing },
        expect.objectContaining({
          status: ImproveRunStatus.AwaitingPlan,
          plan: expect.objectContaining({
            summary: 'Add the endpoint and the page.',
            tier: 3,
            clarifications: expect.stringContaining('A: b'),
          }),
        }),
      );

      const [text, buttons] = notifier.sendWithButtons.mock.calls[0];

      expect(text).toContain('🗺 План к задаче #7');
      expect(text).toContain('1. Add the endpoint');
      expect(text).toContain('(ярус 3)');
      expect(
        buttons[0].map((b: { callback_data: string }) => b.callback_data),
      ).toEqual(['plan:ok:4', 'plan:no:4']);
      expect(storage.delete).toHaveBeenCalled();
      // The work has not started.
      expect(handoff.handToWorker).not.toHaveBeenCalled();
    });

    it.each([
      ['wrote no plan file', { planFile: null }, /не создал PIPE_PLAN\.json/],
      [
        'wrote one that is not JSON',
        { planFile: 'not json' },
        /не является корректным JSON/,
      ],
      [
        'wrote a plan with no step',
        { planFile: '{"steps":[]}' },
        /нет ни одного шага/,
      ],
    ])(
      'a planner that %s → the work goes on without a plan, and says so',
      async (_name, options, why) => {
        const { service, runs, handoff } = setup({ planOn: true, ...options });

        await advance(service, planning(), planningJob());

        expect(handoff.handToWorker).toHaveBeenCalledTimes(1);
        expect(task(handoff).body).not.toContain('The plan the owner approved');
        expect(runs.update).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            status: ImproveRunStatus.Queued,
            note: expect.stringMatching(why),
          }),
        );
      },
    );

    it('a planner job that failed → the same: the work goes on, with the owner’s answers in it', async () => {
      const { service, handoff } = setup({ planOn: true });

      await advance(
        service,
        planning(),
        planningJob({ status: JobStatus.Failed, resultFileId: null }),
      );

      expect(task(handoff).body).toContain('A: b');
      expect(task(handoff).body).not.toContain('Plan this task BEFORE');
    });

    it('a planner job that was stopped → the run is cancelled', async () => {
      const { service, publisher } = setup({ planOn: true });

      await advance(
        service,
        planning(),
        planningJob({ status: JobStatus.Cancelled }),
      );

      expect(publisher.finish).toHaveBeenCalledWith(
        expect.anything(),
        ImproveRunStatus.Cancelled,
        { note: 'Составление плана остановлено' },
      );
    });

    it('does nothing while the planner is still working, and claims the finished one once', async () => {
      const { service, runs } = setup({ planOn: true });

      await advance(
        service,
        planning(),
        planningJob({ status: JobStatus.Running }),
      );
      expect(runs.update).not.toHaveBeenCalled();

      runs.update.mockResolvedValueOnce({ affected: 0 });
      await advance(service, planning(), planningJob());
      expect(runs.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('the owner’s answer', () => {
    const awaiting = (over: object = {}) =>
      run({
        status: ImproveRunStatus.AwaitingPlan,
        plan: {
          summary: 'Add the endpoint and the page.',
          steps: [
            {
              title: 'Add the endpoint',
              files: ['a.ts'],
              check: 'a.spec.ts passes',
            },
            { title: 'Add the page', files: [], check: '' },
          ],
          risks: ['The route name is a guess'],
          clarifications: "\n## The owner's answers\n- Q: a\n  A: b",
          tier: 3,
        },
        ...over,
      });

    it('yes → the work starts with the approved steps (and the earlier answers) in its task, and is not planned again', async () => {
      const { service, runs, handoff } = setup({ planOn: true, tier: 4 });

      runs.findOne.mockResolvedValue(awaiting());
      await service.approvePlan(4);

      expect(handoff.tierOf).not.toHaveBeenCalled();
      expect(handoff.handToWorker).toHaveBeenCalledTimes(1);

      const body = task(handoff).body;

      expect(body).toContain("The owner's answers");
      expect(body).toContain('## The plan the owner approved — follow it');
      expect(body).toContain(
        'After each step run `node scripts/verify-changed.mjs`',
      );
      expect(body).toContain('1. Add the endpoint');
      expect(handoff.handToWorker.mock.calls[0][1]).toBe('sonnet');
      expect(runs.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          status: ImproveRunStatus.Queued,
          note: 'Запуск по утверждённому плану: шаги — в задаче, проверка после каждого',
        }),
      );
    });

    it('no → nothing is done and the run is closed', async () => {
      const { service, runs, publisher, handoff } = setup({ planOn: true });

      runs.findOne.mockResolvedValue(awaiting());
      await service.rejectPlan(4);

      expect(publisher.finish).toHaveBeenCalledWith(
        expect.anything(),
        ImproveRunStatus.Cancelled,
        { note: 'План отклонён владельцем — работа не начиналась' },
      );
      expect(handoff.handToWorker).not.toHaveBeenCalled();
    });

    it('is refused for a run that does not wait for a plan (a stale button, a second tap)', async () => {
      const { service, runs, handoff } = setup({ planOn: true });

      runs.findOne.mockResolvedValue(
        awaiting({ status: ImproveRunStatus.Queued }),
      );
      await expect(service.approvePlan(4)).rejects.toThrow(ConflictException);
      await expect(service.rejectPlan(4)).rejects.toThrow(ConflictException);

      runs.findOne.mockResolvedValue(awaiting());
      runs.update.mockResolvedValueOnce({ affected: 0 });
      await expect(service.approvePlan(4)).rejects.toThrow(ConflictException);
      expect(handoff.handToWorker).not.toHaveBeenCalled();
    });

    it('the Telegram buttons reach the same answers', async () => {
      const { service, runs, callbacks, handoff, publisher } = setup({
        planOn: true,
      });

      service.onModuleInit();
      runs.findOne.mockResolvedValue(awaiting());

      await expect(callbacks.dispatch('plan:ok:4')).resolves.toBe(
        '✅ План принят — задача #7 пошла в работу',
      );
      expect(handoff.handToWorker).toHaveBeenCalledTimes(1);

      // (the first answer changed that run object, as the database row would have been)
      runs.findOne.mockResolvedValue(awaiting());
      await expect(callbacks.dispatch('plan:no:4')).resolves.toBe(
        '✖ План отклонён — запуск по задаче #7 остановлен',
      );
      expect(publisher.finish).toHaveBeenCalledTimes(1);

      await expect(callbacks.dispatch('plan:maybe:4')).resolves.toBe(
        'Кнопка не распознана',
      );
      await expect(callbacks.dispatch('plan:ok:x')).resolves.toBe(
        'Кнопка не распознана',
      );

      runs.findOne.mockResolvedValue(
        awaiting({ status: ImproveRunStatus.Queued }),
      );
      await expect(callbacks.dispatch('plan:ok:4')).resolves.toMatch(
        /^⛔ План уже решён/,
      );
    });
  });
});
