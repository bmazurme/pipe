import { ImproveAutoStartService } from './improve-auto-start.service';

function setup() {
  const settings = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    save: jest.fn(async (s: object) => s),
  };
  const workers = {
    create: jest.fn().mockResolvedValue({ id: 321 }),
    findUnstartedIssueParcels: jest.fn().mockResolvedValue([]),
  };
  const appLogs = { record: jest.fn() };
  const service = new ImproveAutoStartService(
    settings as never,
    workers as never,
    appLogs as never,
  );

  return { service, settings, workers, appLogs };
}

describe('auto-start of pushed parcels', () => {
  it("starts a job for each parcel the query returns, with the account's model", async () => {
    const { service, settings, workers } = setup();
    const since = new Date('2026-10-01T00:00:00Z');
    settings.find.mockResolvedValue([
      { userId: 3, autoStartModel: 'opus', autoStartSince: since },
    ]);
    workers.findUnstartedIssueParcels.mockResolvedValue([{ id: 40 }]);
    workers.create.mockResolvedValue({ id: 77 });

    await service.autoStartParcels();

    expect(workers.create).toHaveBeenCalledTimes(1);
    expect(workers.create).toHaveBeenCalledWith(3, {
      sourceFileId: 40,
      model: 'opus',
    });
    // Worker owns which parcels are eligible; Improve only asks, excluding its own.
    expect(workers.findUnstartedIssueParcels).toHaveBeenCalledWith(
      3,
      since,
      expect.any(Number),
      'improve:',
    );
  });

  it('keeps going when one parcel cannot be started', async () => {
    const { service, settings, workers } = setup();
    settings.find.mockResolvedValue([
      { userId: 3, autoStartModel: 'gpt', autoStartSince: new Date() },
    ]);
    workers.findUnstartedIssueParcels.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    workers.create
      .mockRejectedValueOnce(new Error('File not found'))
      .mockResolvedValueOnce({ id: 9 });

    await service.autoStartParcels();

    expect(workers.create).toHaveBeenCalledTimes(2);
  });

  it('remembers when auto-start was switched on, so old parcels are never swept up', async () => {
    const { service, settings } = setup();

    await service.saveSettings(3, 'sonnet');
    expect(settings.save).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 3,
        autoStartModel: 'sonnet',
        autoStartSince: expect.any(Date),
      }),
    );

    await service.saveSettings(3, null);
    expect(settings.save).toHaveBeenLastCalledWith({
      userId: 3,
      autoStartModel: null,
      autoStartSince: null,
      autoRepairCi: true,
      autoRedoConflicts: false,
      clarifyBeforeRun: 'off',
      planBeforeRun: false,
    });
    await expect(service.saveSettings(3, 'nope')).rejects.toThrow(
      /Неизвестная модель/,
    );
  });
});

describe('ImproveAutoStartService.saveReviewModel', () => {
  it('stores the model that checks the results, and null switches it off', async () => {
    const { service, settings } = setup();

    await expect(service.saveReviewModel(3, 'deepseek')).resolves.toBe(
      'deepseek',
    );
    expect(settings.save).toHaveBeenLastCalledWith({
      userId: 3,
      reviewModel: 'deepseek',
    });

    await expect(service.saveReviewModel(3, null)).resolves.toBeNull();
    expect(settings.save).toHaveBeenLastCalledWith({
      userId: 3,
      reviewModel: null,
    });
  });

  it('does not touch the other settings', async () => {
    const { service, settings } = setup();

    await service.saveReviewModel(3, 'qwen');

    expect(Object.keys(settings.save.mock.calls[0][0]).sort()).toEqual([
      'reviewModel',
      'userId',
    ]);
  });

  it.each(['auto', 'codex', 'nope'])(
    'refuses «%s» as a reviewer',
    async (model) => {
      const { service, settings } = setup();

      await expect(service.saveReviewModel(3, model)).rejects.toThrow();
      expect(settings.save).not.toHaveBeenCalled();
    },
  );
});

describe('ImproveAutoStartService.saveSettings', () => {
  it('keeps the CI-repair switch when only the auto-start model is saved, and the other way round', async () => {
    const { service, settings } = setup();
    settings.findOne.mockResolvedValue({
      userId: 3,
      autoStartModel: 'sonnet',
      autoRepairCi: false,
    });

    await service.saveSettings(3, 'opus');
    expect(settings.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ autoStartModel: 'opus', autoRepairCi: false }),
    );

    await service.saveSettings(3, 'sonnet', true);
    expect(settings.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ autoRepairCi: true }),
    );
  });

  it('defaults to repairing CI when nothing is stored yet', async () => {
    const { service, settings } = setup();

    await service.saveSettings(3, null);

    expect(settings.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ autoRepairCi: true }),
    );
  });
});

describe('ImproveAutoStartService conflict redo switch', () => {
  it('is off for an account that never saved settings, and saving other settings does not switch it on or off', async () => {
    const { service, settings } = setup();

    await service.saveSettings(3, null, true, true);
    expect(settings.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ autoRedoConflicts: true }),
    );

    settings.findOne.mockResolvedValue({
      userId: 3,
      autoStartModel: null,
      autoStartSince: null,
      autoRepairCi: true,
      autoRedoConflicts: true,
    });
    await service.saveSettings(3, null, false);
    expect(settings.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ autoRepairCi: false, autoRedoConflicts: true }),
    );
  });
});

describe('ImproveAutoStartService while the automation is paused', () => {
  it('leaves the parcels in Storage', async () => {
    const { service, settings } = setup();
    (service as unknown as { control: object }).control = {
      isPaused: jest.fn().mockResolvedValue(true),
    };

    await service.autoStartParcels();

    expect(settings.find).not.toHaveBeenCalled();
  });
});

describe('ImproveAutoStartService.saveWeeklyBudget', () => {
  it('keeps what is stored when nothing is sent, and when the same budget is sent again', async () => {
    const { service, settings } = setup();

    settings.findOne.mockResolvedValue({ userId: 7, weeklyBudgetUsd: 40 });

    await expect(service.saveWeeklyBudget(7, undefined)).resolves.toBe(40);
    await expect(service.saveWeeklyBudget(7, 40)).resolves.toBe(40);
    expect(settings.save).not.toHaveBeenCalled();
  });

  it('saves a new budget and forgets the warning about the old one, so the new line is warned about on its own', async () => {
    const { service, settings } = setup();

    settings.findOne.mockResolvedValue({ userId: 7, weeklyBudgetUsd: 40 });

    await expect(service.saveWeeklyBudget(7, 80)).resolves.toBe(80);
    expect(settings.save).toHaveBeenCalledWith({
      userId: 7,
      weeklyBudgetUsd: 80,
      budgetWarnedAt: null,
    });
  });

  it('switches the budget off with 0, and starts from 0 for an account that never saved settings', async () => {
    const { service, settings } = setup();

    await expect(service.saveWeeklyBudget(7, undefined)).resolves.toBe(0);

    settings.findOne.mockResolvedValue({ userId: 7, weeklyBudgetUsd: 40 });
    await expect(service.saveWeeklyBudget(7, 0)).resolves.toBe(0);
    expect(settings.save).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7, weeklyBudgetUsd: 0 }),
    );
  });
});
