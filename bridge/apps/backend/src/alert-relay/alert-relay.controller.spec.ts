import { AlertRelayController } from './alert-relay.controller';

describe('AlertRelayController', () => {
  const make = (send: jest.Mock) => new AlertRelayController({ send } as never);

  it('relays a machine alert with its host, trimmed, and says whether it went out', async () => {
    const send = jest.fn().mockResolvedValue(true);

    await expect(
      make(send).alert({ host: 'ubuntu-white', text: '  disk 95%  ' }),
    ).resolves.toEqual({ delivered: true });
    expect(send).toHaveBeenCalledWith('📟 ubuntu-white: disk 95%', {
      urgent: false,
    });
  });

  it('passes «urgent» through (it goes out now, quiet hours or not)', async () => {
    const send = jest.fn().mockResolvedValue(false);

    await expect(
      make(send).alert({ host: 'vm', text: 'leader down', urgent: true }),
    ).resolves.toEqual({ delivered: false });
    expect(send).toHaveBeenCalledWith('📟 vm: leader down', { urgent: true });
  });
});
