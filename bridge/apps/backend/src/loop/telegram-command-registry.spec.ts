import {
  MAX_REPLY_CHARS,
  TelegramCommandRegistry,
  TelegramReplyRegistry,
} from './telegram-callbacks';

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

describe('TelegramReplyRegistry', () => {
  it('ignores text when nobody is registered', async () => {
    expect(await new TelegramReplyRegistry().dispatch('hello')).toBeNull();
  });

  it('asks the modules in order, the first one that takes the text wins, and null from all means ignored', async () => {
    const registry = new TelegramReplyRegistry();
    const asked: string[] = [];

    registry.register('a', async () => {
      asked.push('a');

      return null;
    });
    registry.register('b', async (reply) => {
      asked.push('b');

      return `b got «${reply.text}» replying to ${reply.replyToMessageId}`;
    });
    registry.register('c', async () => {
      asked.push('c');

      return 'never';
    });

    expect(await registry.dispatch('  мой ответ  ', 7)).toBe(
      'b got «мой ответ» replying to 7',
    );
    expect(asked).toEqual(['a', 'b']);
    expect(registry.list()).toEqual(['a', 'b', 'c']);

    const none = new TelegramReplyRegistry();

    none.register('a', async () => null);
    expect(await none.dispatch('x')).toBeNull();
  });

  it('hides a credential-shaped value before any module sees the text', async () => {
    const registry = new TelegramReplyRegistry();
    let seen = '';

    registry.register('a', async (reply) => {
      seen = reply.text;

      return 'ok';
    });
    await registry.dispatch('мой ключ ghp_abcdefghijklmnopqrstuvwxyz0123 вот');

    expect(seen).not.toContain('ghp_abcdef');
    expect(seen).toContain('скрыто');
  });

  it('refuses an answer that is too long instead of cutting it, and does not even ask the modules', async () => {
    const registry = new TelegramReplyRegistry();
    const handler = jest.fn(async () => 'ok');

    registry.register('a', handler);

    const answer = await registry.dispatch('я'.repeat(MAX_REPLY_CHARS + 1));

    expect(answer).toContain('слишком длинный');
    expect(handler).not.toHaveBeenCalled();
    expect(await registry.dispatch('   ')).toBeNull();
  });

  it('answers with the failure of a module instead of throwing', async () => {
    const registry = new TelegramReplyRegistry();

    registry.register('vector', async () => {
      throw new Error('boom');
    });

    expect(await registry.dispatch('hi')).toBe('⛔ vector: boom');
  });
});
