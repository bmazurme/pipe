import { WorkersController } from './workers.controller';

describe('WorkersController config: key probes run alongside the config', () => {
  const currentUser = { id: 5, workerId: 7 };

  it('starts dueProbes before configForPrincipal resolves', async () => {
    let resolveConfig!: (value: unknown) => void;
    const configForPrincipal = jest.fn().mockReturnValue(
      new Promise((resolve) => {
        resolveConfig = resolve;
      }),
    );
    const dueProbes = jest.fn().mockResolvedValue([{ id: 3, apiKey: 'sk-x' }]);
    const controller = new WorkersController(
      { configForPrincipal } as never,
      { resolve: jest.fn() } as never,
      { dueProbes } as never,
    );

    const pending = controller.config(currentUser);

    expect(configForPrincipal).toHaveBeenCalled();
    expect(dueProbes).toHaveBeenCalledWith(5, 7);

    resolveConfig({
      limitsRefreshMin: 0,
      limitsRefreshRequestedAt: null,
      keyProbes: [],
    });
    const result = await pending;

    expect(result.keyProbes).toEqual([{ id: 3, apiKey: 'sk-x' }]);
  });

  it('still rejects when configForPrincipal rejects, even if the probes also fail', async () => {
    const controller = new WorkersController(
      {
        configForPrincipal: jest.fn().mockRejectedValue(new Error('no worker')),
      } as never,
      { resolve: jest.fn() } as never,
      { dueProbes: jest.fn().mockRejectedValue(new Error('db')) } as never,
    );

    await expect(controller.config(currentUser)).rejects.toThrow('no worker');
  });
});
