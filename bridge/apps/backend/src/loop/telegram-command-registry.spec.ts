import { TelegramCommandRegistry } from './telegram-callbacks';

describe('TelegramCommandRegistry', () => {
  it('hands the rest of the line to the module that owns the command, whatever the case', async () => {
    const registry = new TelegramCommandRegistry();

    registry.register('/Habr', async (args) => `got «${args}»`);

    expect(await registry.dispatch('/habr', 'a b')).toBe('got «a b»');
    expect(await registry.dispatch('/other', '')).toBeNull();
  });

  it('answers with the failure instead of throwing, and lists what is registered in order', async () => {
    const registry = new TelegramCommandRegistry();

    registry.register('/b', async () => {
      throw new Error('boom');
    });
    registry.register('/a', async () => 'ok');

    expect(await registry.dispatch('/b', '')).toBe('⛔ boom');
    expect(registry.list()).toEqual(['/a', '/b']);
  });
});
