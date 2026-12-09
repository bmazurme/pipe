import { ChatOneShotService } from './chat-oneshot.service';
import { ChatModel } from './entities/chat.entity';
import {
  ChatMessageRole,
  ChatMessageStatus,
} from './entities/chat-message.entity';

function setup(
  answers: Array<{ status: ChatMessageStatus; content?: string } | null>,
) {
  const queue = [...answers];
  const chats = {
    createChat: jest.fn().mockResolvedValue({ id: 7 }),
    renameChat: jest.fn().mockResolvedValue(undefined),
    sendMessage: jest.fn().mockResolvedValue({ assistantMessage: { id: 70 } }),
    listMessages: jest.fn(async () => {
      const next = queue.length > 1 ? queue.shift() : queue[0];

      return next
        ? [{ id: 70, role: ChatMessageRole.Assistant, content: '', ...next }]
        : [];
    }),
    removeChat: jest.fn().mockResolvedValue(undefined),
  };

  return { service: new ChatOneShotService(chats as never), chats };
}

const ask = (service: ChatOneShotService, over = {}) =>
  service.ask({
    userId: 1,
    model: ChatModel.Haiku,
    purpose: 'habr',
    title: 'Хабр',
    prompt: 'вопрос',
    timeoutMs: 200,
    pollMs: 5,
    ...over,
  });

describe('ChatOneShotService', () => {
  it('asks in a chat of its own with the purpose and the model, reads the answer and deletes the chat', async () => {
    const { service, chats } = setup([
      { status: ChatMessageStatus.Pending },
      { status: ChatMessageStatus.Running },
      { status: ChatMessageStatus.Complete, content: 'ответ' },
    ]);

    expect(await ask(service)).toBe('ответ');
    expect(chats.createChat).toHaveBeenCalledWith(
      1,
      { model: 'haiku' },
      'habr',
    );
    expect(chats.sendMessage).toHaveBeenCalledWith(7, 1, 'вопрос');
    expect(chats.removeChat).toHaveBeenCalledWith(7, 1);
  });

  it('gives null for a failed turn, and still deletes the chat', async () => {
    const { service, chats } = setup([{ status: ChatMessageStatus.Failed }]);

    expect(await ask(service)).toBeNull();
    expect(chats.removeChat).toHaveBeenCalled();
  });

  it('gives null when no worker answers in time', async () => {
    const { service, chats } = setup([{ status: ChatMessageStatus.Pending }]);

    expect(await ask(service, { timeoutMs: 30 })).toBeNull();
    expect(chats.removeChat).toHaveBeenCalled();
  });

  it('gives null when something throws, and a failing delete changes nothing', async () => {
    const { service, chats } = setup([]);

    chats.sendMessage.mockRejectedValue(new Error('db down'));
    chats.removeChat.mockRejectedValue(new Error('gone'));

    expect(await ask(service)).toBeNull();
  });

  it('deletes nothing when the chat was never made', async () => {
    const { service, chats } = setup([]);

    chats.createChat.mockRejectedValue(new Error('no such key'));

    expect(await ask(service)).toBeNull();
    expect(chats.removeChat).not.toHaveBeenCalled();
  });
});
