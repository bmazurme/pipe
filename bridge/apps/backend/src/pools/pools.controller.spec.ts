import { PoolsController } from './pools.controller';

describe('PoolsController', () => {
  it('hands the audit as it is', async () => {
    const view = {
      verdict: 'ok',
      checkedAt: '2026-12-18T10:00:00.000Z',
      pools: [],
    };
    const controller = new PoolsController({
      view: jest.fn(async () => view),
    } as never);

    await expect(controller.view()).resolves.toBe(view);
  });
});
