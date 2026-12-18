import { TelegramCommandRegistry } from '../loop/telegram-callbacks';
import type { VectorSettings } from './entities/vector-settings.entity';
import { VectorService } from './vector.service';

function build(
  over: { chats?: unknown[]; probeOk?: boolean; reason?: string } = {},
) {
  let row: VectorSettings | null = null;
  const repo = {
    findOne: jest.fn(async () => row),
    create: jest.fn(
      (value: Partial<VectorSettings>) => value as VectorSettings,
    ),
    save: jest.fn(async (value: VectorSettings) => {
      row = value;

      return value;
    }),
  };
  const telegram = {
    request: jest.fn(async () =>
      over.probeOk === false
        ? { ok: false, reason: over.reason ?? 'chat not found' }
        : { ok: true },
    ),
  };
  const chats = { list: jest.fn(async () => over.chats ?? []) };
  const commands = new TelegramCommandRegistry();
  const service = new VectorService(
    repo as never,
    telegram as never,
    chats as never,
    commands,
  );

  service.onModuleInit();

  return { service, commands, repo, telegram };
}

describe('VectorService', () => {
  it('registers its commands', () => {
    const { commands } = build();

    expect(commands.list()).toEqual([
      '/vector',
      '/vector_chat',
      '/vector_models',
      '/vector_off',
      '/vector_on',
    ]);
  });

  it('creates its settings row with the defaults on first use, once', async () => {
    const { service, repo } = build();

    const first = await service.settings();
    const second = await service.settings();

    expect(first.models).toEqual(['haiku', 'deepseek', 'qwen', 'gpt']);
    expect(first.githubLogins).toEqual(['ntlstl']);
    expect(first.newReposPrivate).toBe(true);
    expect(first).toMatchObject({
      questionsPerDay: 2,
      questionFromHour: 10,
      questionToHour: 20,
      answersToModel: false,
    });
    expect(first.enabled).toBe(true);
    expect(second).toBe(first);
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it('/vector says what is on, the skills list and that the rest is still to come', async () => {
    const { commands } = build();
    const text = await commands.dispatch('/vector', '');

    expect(text).toContain('включён');
    expect(text).toContain('Техническая компетенция');
    expect(text).toContain('haiku → deepseek → qwen → gpt');
    expect(text).toContain('следующих этапах');
  });

  it('switches off and on', async () => {
    const { commands, service } = build();

    expect(await commands.dispatch('/vector_off', '')).toContain('выключен');
    expect((await service.settings()).enabled).toBe(false);
    expect(await commands.dispatch('/vector', '')).toContain('выключен');
    expect(await commands.dispatch('/vector_on', '')).toContain('включён');
    expect((await service.settings()).enabled).toBe(true);
  });

  it('/vector_models shows the pool, sets it without repeats, refuses an unknown name and warns about a pool of one', async () => {
    const { commands, service } = build();

    expect(await commands.dispatch('/vector_models', '')).toContain(
      'haiku → deepseek → qwen → gpt',
    );
    expect(
      await commands.dispatch('/vector_models', 'gpt, haiku haiku'),
    ).toContain('gpt → haiku');
    expect((await service.settings()).models).toEqual(['gpt', 'haiku']);
    expect(await commands.dispatch('/vector_models', 'gpt llama')).toContain(
      'llama',
    );
    expect((await service.settings()).models).toEqual(['gpt', 'haiku']);
    expect(await commands.dispatch('/vector_models', 'qwen')).toContain(
      'единая точка отказа',
    );
  });

  it('/vector_chat: refuses what is not a chat id, binds after a test message, says why a chat does not answer, and unbinds', async () => {
    const { commands, service, telegram } = build({
      chats: [{ chatId: '-100500', title: 'Vector', botStatus: 'member' }],
    });

    expect(await commands.dispatch('/vector_chat', 'hello world')).toContain(
      'не похоже',
    );
    expect(telegram.request).not.toHaveBeenCalled();

    expect(await commands.dispatch('/vector_chat', '-100500')).toContain(
      'Vector',
    );
    expect((await service.settings()).chatId).toBe('-100500');
    expect(await commands.dispatch('/vector', '')).toContain(
      'Чат для подборок: Vector',
    );
    expect(await commands.dispatch('/vector_chat', 'off')).toContain('отвязан');
    expect((await service.settings()).chatId).toBeNull();
  });

  it('does not bind a chat the bot cannot write to', async () => {
    const { commands, service } = build({
      probeOk: false,
      reason: 'Forbidden: bot was kicked',
    });
    const answer = await commands.dispatch('/vector_chat', '-100999');

    expect(answer).toContain('Forbidden: bot was kicked');
    expect((await service.settings()).chatId).toBeNull();
  });

  it('lists the groups the bot is in when asked without an argument', async () => {
    const { commands } = build({
      chats: [
        { chatId: '-1', title: 'Группа', type: 'group', botStatus: 'member' },
        { chatId: '-2', title: 'Старая', type: 'group', botStatus: 'left' },
      ],
    });
    const answer = (await commands.dispatch('/vector_chat', '')) ?? '';

    expect(answer).toContain('/vector_chat -1');
    expect(answer).not.toContain('Старая');
  });
});
