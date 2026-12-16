import { NotFoundException } from '@nestjs/common';

import { VpnAgentController } from './vpn-agent.controller';

const build = (over: {
  getActive?: jest.Mock;
  resolveMany?: jest.Mock;
  resolveStandby?: jest.Mock;
}) => {
  const connections = {
    getActive: over.getActive ?? jest.fn().mockResolvedValue({ id: 3 }),
  };
  const resolver = {
    resolveMany:
      over.resolveMany ??
      jest.fn().mockResolvedValue(['vless://a', 'vless://b']),
    resolveStandby: over.resolveStandby ?? jest.fn().mockResolvedValue([]),
  };

  return {
    connections,
    resolver,
    controller: new VpnAgentController(connections as never, resolver as never),
  };
};

describe('VpnAgentController', () => {
  it("hands out the active connection's links and the standby ones that are not already among them", async () => {
    const resolveStandby = jest.fn().mockResolvedValue(['vless://spare']);
    const { controller, resolver } = build({ resolveStandby });

    await expect(controller.pool()).resolves.toEqual({
      links: ['vless://a', 'vless://b'],
      standby: ['vless://spare'],
    });
    expect(resolver.resolveMany).toHaveBeenCalledWith(3);
    expect(resolveStandby).toHaveBeenCalledWith(['vless://a', 'vless://b']);
  });

  it('with no active connection answers an empty pool (and the standby links) instead of an error — the sync keeps its config and says so', async () => {
    const { controller, resolver } = build({
      getActive: jest.fn().mockRejectedValue(new NotFoundException('none')),
      resolveStandby: jest.fn().mockResolvedValue(['vless://spare']),
    });

    await expect(controller.pool()).resolves.toEqual({
      links: [],
      standby: ['vless://spare'],
    });
    expect(resolver.resolveMany).not.toHaveBeenCalled();
  });

  it('lets a real failure through (a 500 is «bridge has a problem», not «the pool is empty»)', async () => {
    const { controller } = build({
      getActive: jest.fn().mockRejectedValue(new Error('db down')),
    });

    await expect(controller.pool()).rejects.toThrow('db down');
  });

  it('lets a link-resolution failure through, too — a stale config is better than an empty one', async () => {
    const { controller } = build({
      resolveMany: jest.fn().mockRejectedValue(new Error('panel down')),
    });

    await expect(controller.pool()).rejects.toThrow('panel down');
  });
});
