import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Test, TestingModule } from '@nestjs/testing';
import { Repository } from 'typeorm';

import { UPLOAD_ROOT as UPLOAD_DIR } from '../uploads/upload-files';
import { FILE_STORE } from '../storage/file-store/file-store';
import { LocalFileStore } from '../storage/file-store/local-file-store';
import { ChatMessageResponseDto } from './dto/chat-message-response.dto';
import { ContextService } from '../context/context.service';
import { ProviderCredentialsService } from '../worker/provider-credentials.service';
import { WorkerService } from '../worker/worker.service';
import { ChatAttachmentsService } from './chat-attachments.service';
import { ChatService } from './chat.service';
import { ChatAttachment } from './entities/chat-attachment.entity';
import { Chat, ChatModel } from './entities/chat.entity';
import {
  ChatMessage,
  ChatMessageRole,
  ChatMessageStatus,
} from './entities/chat-message.entity';

type MockRepository<T extends object> = Partial<
  Record<keyof Repository<T>, jest.Mock>
>;

function createMockRepository<T extends object>(): MockRepository<T> {
  return {
    find: jest.fn(),
    count: jest.fn(),
    findOne: jest.fn(),
    findOneByOrFail: jest.fn(),
    save: jest.fn(),
    delete: jest.fn(),
    query: jest.fn(),
  };
}

describe('ChatService', () => {
  let service: ChatService;
  let chatRepository: MockRepository<Chat>;
  let messageRepository: MockRepository<ChatMessage>;
  let attachmentRepository: MockRepository<ChatAttachment>;

  beforeEach(async () => {
    chatRepository = createMockRepository<Chat>();
    messageRepository = createMockRepository<ChatMessage>();
    // No attachments unless a test adds some.
    attachmentRepository = createMockRepository<ChatAttachment>();
    attachmentRepository.find!.mockResolvedValue([]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ChatService,
        ChatAttachmentsService,
        { provide: getRepositoryToken(Chat), useValue: chatRepository },
        {
          provide: getRepositoryToken(ChatMessage),
          useValue: messageRepository,
        },
        {
          provide: getRepositoryToken(ChatAttachment),
          useValue: attachmentRepository,
        },
        { provide: FILE_STORE, useValue: new LocalFileStore(UPLOAD_DIR) },
        { provide: ContextService, useValue: { findOwned: jest.fn() } },
        { provide: WorkerService, useValue: { findOwned: jest.fn() } },
        {
          provide: ProviderCredentialsService,
          useValue: { existsFor: jest.fn().mockResolvedValue(true) },
        },
      ],
    }).compile();

    service = module.get(ChatService);
  });

  describe('createChat', () => {
    it('saves a new chat for the given model', async () => {
      chatRepository.save!.mockImplementation((c) =>
        Promise.resolve({ id: 1, ...c }),
      );

      const chat = await service.createChat(7, { model: ChatModel.Gpt });

      expect(chatRepository.save).toHaveBeenCalledWith({
        userId: 7,
        model: ChatModel.Gpt,
        providerCredentialId: null,
        fallbackModels: null,
        title: null,
        purpose: null,
        requiredCapability: null,
      });
      expect(chat).toMatchObject({ id: 1, model: ChatModel.Gpt });
    });
  });

  describe('findOwnedChat', () => {
    it('throws NotFoundException when the chat does not belong to the user', async () => {
      chatRepository.findOne!.mockResolvedValue(null);
      await expect(service.findOwnedChat(1, 7)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('renameChat', () => {
    it('updates the title of an owned chat', async () => {
      chatRepository.findOne!.mockResolvedValue({
        id: 1,
        userId: 7,
        title: null,
        purpose: null,
      });
      chatRepository.save!.mockImplementation(async (chat) => chat);

      const result = await service.renameChat(1, 7, 'New title');

      expect(chatRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1, title: 'New title' }),
      );
      expect(result.title).toBe('New title');
    });

    it('throws NotFoundException for a chat owned by someone else', async () => {
      chatRepository.findOne!.mockResolvedValue(null);
      await expect(service.renameChat(1, 7, 'New title')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('removeChat', () => {
    it('deletes an owned chat', async () => {
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      await service.removeChat(1, 7);
      expect(chatRepository.delete).toHaveBeenCalledWith(1);
    });
  });

  describe('without loading the context snapshot', () => {
    it('findAllByUser selects no contextText', async () => {
      chatRepository.find!.mockResolvedValue([]);
      await service.findAllByUser(7);

      const arg = chatRepository.find!.mock.calls[0][0];
      expect(arg.select).toContain('title');
      expect(arg.select).not.toContain('contextText');
    });

    it('listMessages checks ownership with a select of id only', async () => {
      chatRepository.findOne!.mockResolvedValue({ id: 1 });
      messageRepository.find!.mockResolvedValue([]);
      await service.listMessages(1, 7);

      expect(chatRepository.findOne).toHaveBeenCalledWith({
        select: ['id'],
        where: { id: 1, userId: 7 },
      });
    });
  });

  describe('listMessages', () => {
    it('throws NotFoundException for a chat owned by someone else', async () => {
      chatRepository.findOne!.mockResolvedValue(null);
      await expect(service.listMessages(1, 7)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('returns messages ordered by createdAt ascending', async () => {
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.find!.mockResolvedValue([]);

      await service.listMessages(1, 7);

      expect(messageRepository.find).toHaveBeenCalledWith({
        where: { chatId: 1 },
        order: { createdAt: 'ASC' },
      });
    });

    it('with updatedAfter returns only the messages that changed since then, in the same order', async () => {
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.find!.mockResolvedValue([]);
      const since = new Date('2026-10-16T12:00:00.000Z');

      await service.listMessages(1, 7, since);

      const options = messageRepository.find!.mock.calls[0][0] as {
        where: { chatId: number; updatedAt: { _type: string; _value: Date } };
        order: object;
      };

      expect(options.where.chatId).toBe(1);
      expect(options.where.updatedAt._type).toBe('moreThan');
      expect(options.where.updatedAt._value).toEqual(since);
      expect(options.order).toEqual({ createdAt: 'ASC' });
    });
  });

  describe('sendMessage', () => {
    it('creates a complete user message and a pending assistant message', async () => {
      const chat = { id: 1, userId: 7 };
      chatRepository.findOne!.mockResolvedValue(chat);
      chatRepository.save!.mockResolvedValue(chat);
      messageRepository
        .save!.mockImplementationOnce((m) => Promise.resolve({ id: 10, ...m }))
        .mockImplementationOnce((m) => Promise.resolve({ id: 11, ...m }));

      const { userMessage, assistantMessage } = await service.sendMessage(
        1,
        7,
        'hello',
      );

      expect(messageRepository.save).toHaveBeenNthCalledWith(1, {
        chatId: 1,
        role: ChatMessageRole.User,
        content: 'hello',
        status: ChatMessageStatus.Complete,
      });
      expect(messageRepository.save).toHaveBeenNthCalledWith(2, {
        chatId: 1,
        role: ChatMessageRole.Assistant,
        content: '',
        status: ChatMessageStatus.Pending,
      });
      expect(userMessage.id).toBe(10);
      expect(assistantMessage.id).toBe(11);
      expect(assistantMessage.status).toBe(ChatMessageStatus.Pending);
      // Bumps the chat's own updatedAt so the most-recently-active chat sorts first.
      expect(chatRepository.save).toHaveBeenCalledWith(chat);
    });
  });

  // A key pasted into a chat (or echoed by the model) is not kept: the history is also what the model is given.
  describe('credentials in messages', () => {
    const KEY = 'ghp_AbCdEfGhIjKlMnOpQrSt1234';
    const running = {
      id: 99,
      chatId: 1,
      role: ChatMessageRole.Assistant,
      content: '',
      status: ChatMessageStatus.Running,
    };

    it('hides a credential in the user message when it is saved, and leaves ordinary text alone', async () => {
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      chatRepository.save!.mockResolvedValue({ id: 1 });
      messageRepository.save!.mockImplementation((m) =>
        Promise.resolve({ id: 10, ...m }),
      );

      const { userMessage } = await service.sendMessage(
        1,
        7,
        `клонируй с токеном ${KEY}, а password: пароль не подходит — почему?`,
      );

      expect(userMessage.content).toBe(
        'клонируй с токеном [скрыто: токен GitHub], а password: пароль не подходит — почему?',
      );
    });

    it('hides a credential in the model reply, its reasoning, its partial text and a failure', async () => {
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.findOne!.mockResolvedValue({ ...running });
      messageRepository.save!.mockImplementation((m) => Promise.resolve(m));
      messageRepository.update = jest.fn().mockResolvedValue({ affected: 1 });

      const done = await service.completeTurn(
        99,
        7,
        `вот ${KEY}`,
        `думаю про ${KEY}`,
      );

      expect(done.content).toBe('вот [скрыто: токен GitHub]');
      expect(done.reasoning).toBe('думаю про [скрыто: токен GitHub]');

      messageRepository.findOne!.mockResolvedValue({ ...running });
      await service.reportProgress(99, 7, `пишу ${KEY}`);
      expect(messageRepository.update).toHaveBeenCalledWith(
        { id: 99, status: ChatMessageStatus.Running },
        { progress: 'пишу [скрыто: токен GitHub]' },
      );

      messageRepository.findOne!.mockResolvedValue({ ...running });
      const failed = await service.failTurn(99, 7, `401 for ${KEY}`);

      expect(failed.errorMessage).toBe('401 for [скрыто: токен GitHub]');
    });
  });

  describe('claim', () => {
    // node-postgres (via TypeORM's Repository.query) returns
    // [rows, affectedCount] for an UPDATE, not a flat rows array — these
    // mocks match that real shape, not a plain SELECT's.
    it('returns null when nothing is pending', async () => {
      messageRepository.query!.mockResolvedValue([[], 0]);
      await expect(service.claim(7)).resolves.toBeNull();
    });

    it('claims the oldest pending message atomically and returns history excluding the claimed placeholder', async () => {
      messageRepository.query!.mockResolvedValue([[{ id: 99 }], 1]);
      messageRepository.findOneByOrFail!.mockResolvedValue({
        id: 99,
        chatId: 1,
        role: ChatMessageRole.Assistant,
        content: '',
        status: ChatMessageStatus.Running,
      });
      chatRepository.findOneByOrFail!.mockResolvedValue({
        id: 1,
        userId: 7,
        model: ChatModel.Sonnet,
      });
      messageRepository.find!.mockResolvedValue([
        {
          id: 98,
          role: ChatMessageRole.User,
          content: 'hi',
          status: ChatMessageStatus.Complete,
        },
        {
          id: 99,
          role: ChatMessageRole.Assistant,
          content: '',
          status: ChatMessageStatus.Running,
        },
      ]);

      const result = await service.claim(7);

      expect(messageRepository.query).toHaveBeenCalledWith(
        expect.stringContaining('FOR UPDATE OF cm SKIP LOCKED'),
        [ChatMessageStatus.Running, ChatMessageStatus.Pending, 7],
      );
      expect(result?.message.id).toBe(99);
      expect(result?.chat.model).toBe(ChatModel.Sonnet);
      expect(result?.history).toEqual([
        { role: ChatMessageRole.User, content: 'hi' },
      ]);
    });

    it('excludes failed and pending assistant placeholders from history', async () => {
      messageRepository.query!.mockResolvedValue([[{ id: 103 }], 1]);
      messageRepository.findOneByOrFail!.mockResolvedValue({
        id: 103,
        chatId: 1,
        role: ChatMessageRole.Assistant,
        content: '',
        status: ChatMessageStatus.Running,
      });
      chatRepository.findOneByOrFail!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.find!.mockResolvedValue([
        {
          id: 100,
          role: ChatMessageRole.User,
          content: 'first',
          status: ChatMessageStatus.Complete,
        },
        {
          id: 101,
          role: ChatMessageRole.Assistant,
          content: '',
          status: ChatMessageStatus.Failed,
        },
        {
          id: 102,
          role: ChatMessageRole.User,
          content: 'second',
          status: ChatMessageStatus.Complete,
        },
        {
          id: 103,
          role: ChatMessageRole.Assistant,
          content: '',
          status: ChatMessageStatus.Running,
        },
        {
          id: 104,
          role: ChatMessageRole.Assistant,
          content: '',
          status: ChatMessageStatus.Pending,
        },
      ]);

      const result = await service.claim(7);

      expect(result?.history).toEqual([
        { role: ChatMessageRole.User, content: 'first' },
        { role: ChatMessageRole.User, content: 'second' },
      ]);
      expect(result?.history.some((h) => h.content === '')).toBe(false);
    });
  });

  describe.each([
    ['completeTurn', (id: number) => service.completeTurn(id, 7, 'x')],
    ['failTurn', (id: number) => service.failTurn(id, 7, 'x')],
  ])('%s state guard', (_name, call) => {
    beforeEach(() => {
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
    });

    it('rejects a user-role message without saving', async () => {
      messageRepository.findOne!.mockResolvedValue({
        id: 98,
        chatId: 1,
        role: ChatMessageRole.User,
        content: 'hi',
        status: ChatMessageStatus.Running,
      });

      await expect(call(98)).rejects.toThrow(BadRequestException);
      expect(messageRepository.save).not.toHaveBeenCalled();
    });

    it.each([ChatMessageStatus.Complete, ChatMessageStatus.Failed])(
      'rejects an assistant message already %s without saving',
      async (status) => {
        messageRepository.findOne!.mockResolvedValue({
          id: 99,
          chatId: 1,
          role: ChatMessageRole.Assistant,
          content: 'done',
          status,
        });

        await expect(call(99)).rejects.toThrow(ConflictException);
        expect(messageRepository.save).not.toHaveBeenCalled();
      },
    );

    it('succeeds for a running assistant message', async () => {
      messageRepository.findOne!.mockResolvedValue({
        id: 99,
        chatId: 1,
        role: ChatMessageRole.Assistant,
        content: '',
        status: ChatMessageStatus.Running,
      });
      messageRepository.save!.mockImplementation((m) => Promise.resolve(m));

      await expect(call(99)).resolves.toMatchObject({ id: 99 });
      expect(messageRepository.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('reportProgress', () => {
    const running = {
      id: 99,
      chatId: 1,
      role: ChatMessageRole.Assistant,
      content: '',
      status: ChatMessageStatus.Running,
    };

    it('stores the partial reply of a running turn', async () => {
      messageRepository.findOne!.mockResolvedValue(running);
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.update = jest.fn().mockResolvedValue({ affected: 1 });

      await service.reportProgress(99, 7, 'So far…');

      expect(messageRepository.update).toHaveBeenCalledWith(
        { id: 99, status: ChatMessageStatus.Running },
        { progress: 'So far…' },
      );
    });

    it.each([
      ChatMessageStatus.Pending,
      ChatMessageStatus.Complete,
      ChatMessageStatus.Failed,
    ])(
      'drops a late or early report for a %s message without an error',
      async (status) => {
        messageRepository.findOne!.mockResolvedValue({ ...running, status });
        chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
        messageRepository.update = jest.fn();

        await expect(
          service.reportProgress(99, 7, 'x'),
        ).resolves.toBeUndefined();
        expect(messageRepository.update).not.toHaveBeenCalled();
      },
    );

    it("never takes a report for another user's message", async () => {
      messageRepository.findOne!.mockResolvedValue(running);
      chatRepository.findOne!.mockResolvedValue(null);
      messageRepository.update = jest.fn();

      await expect(service.reportProgress(99, 8, 'x')).rejects.toThrow();
      expect(messageRepository.update).not.toHaveBeenCalled();
    });

    it('is cleared when the turn completes or fails', async () => {
      messageRepository.findOne!.mockResolvedValue({
        ...running,
        progress: 'half',
      });
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.save!.mockImplementation((m) => Promise.resolve(m));

      expect((await service.completeTurn(99, 7, 'done')).progress).toBeNull();

      messageRepository.findOne!.mockResolvedValue({
        ...running,
        progress: 'half',
      });
      expect((await service.failTurn(99, 7, 'boom')).progress).toBeNull();
    });

    it('is shown to the page only while the turn is running', () => {
      const dto = (status: ChatMessageStatus) =>
        ChatMessageResponseDto.fromEntity({
          ...running,
          status,
          progress: 'half',
          errorMessage: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as never);

      expect(dto(ChatMessageStatus.Running).progress).toBe('half');
      expect(dto(ChatMessageStatus.Complete).progress).toBeNull();
      expect(dto(ChatMessageStatus.Pending).progress).toBeNull();
    });
  });

  describe('completeTurn', () => {
    it('fills the message content and marks it complete', async () => {
      messageRepository.findOne!.mockResolvedValue({
        id: 99,
        chatId: 1,
        role: ChatMessageRole.Assistant,
        content: '',
        status: ChatMessageStatus.Running,
      });
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.save!.mockImplementation((m) => Promise.resolve(m));

      const result = await service.completeTurn(99, 7, 'the answer');

      expect(result.content).toBe('the answer');
      expect(result.status).toBe(ChatMessageStatus.Complete);
    });

    it('keeps the reasoning handed over, and null when none was', async () => {
      const stored = {
        id: 99,
        chatId: 1,
        role: ChatMessageRole.Assistant,
        content: '',
        status: ChatMessageStatus.Running,
      };
      messageRepository.findOne!.mockResolvedValue(stored);
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.save!.mockImplementation((m) => Promise.resolve(m));

      const withReasoning = await service.completeTurn(
        99,
        7,
        'the answer',
        'because…',
      );
      expect(withReasoning.reasoning).toBe('because…');

      stored.status = ChatMessageStatus.Running;
      const withoutReasoning = await service.completeTurn(99, 7, 'the answer');
      expect(withoutReasoning.reasoning).toBeNull();
    });

    it.each([ChatMessageStatus.Complete, ChatMessageStatus.Failed])(
      'throws ConflictException and leaves a %s message unchanged',
      async (status) => {
        const stored = {
          id: 99,
          chatId: 1,
          role: ChatMessageRole.Assistant,
          content: 'original',
          status,
        };
        messageRepository.findOne!.mockResolvedValue(stored);
        chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });

        await expect(service.completeTurn(99, 7, 'late')).rejects.toThrow(
          ConflictException,
        );
        expect(stored.content).toBe('original');
        expect(stored.status).toBe(status);
        expect(messageRepository.save).not.toHaveBeenCalled();
      },
    );

    it('throws NotFoundException for a message in a chat owned by someone else', async () => {
      messageRepository.findOne!.mockResolvedValue({ id: 99, chatId: 1 });
      chatRepository.findOne!.mockResolvedValue(null);

      await expect(service.completeTurn(99, 7, 'x')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('failTurn', () => {
    it('marks the message failed with the given error message', async () => {
      messageRepository.findOne!.mockResolvedValue({
        id: 99,
        chatId: 1,
        role: ChatMessageRole.Assistant,
        status: ChatMessageStatus.Running,
      });
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.save!.mockImplementation((m) => Promise.resolve(m));

      const result = await service.failTurn(99, 7, 'boom');

      expect(result.status).toBe(ChatMessageStatus.Failed);
      expect(result.errorMessage).toBe('boom');
    });

    it('keeps only the tail of an oversized error message', async () => {
      messageRepository.findOne!.mockResolvedValue({
        id: 99,
        chatId: 1,
        role: ChatMessageRole.Assistant,
        status: ChatMessageStatus.Running,
      });
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.save!.mockImplementation((m) => Promise.resolve(m));

      const result = await service.failTurn(99, 7, 'a'.repeat(5000) + 'END');

      expect(result.errorMessage).toHaveLength(2000);
      expect(result.errorMessage!.endsWith('END')).toBe(true);
    });

    it.each([ChatMessageStatus.Complete, ChatMessageStatus.Failed])(
      'throws ConflictException for a %s message',
      async (status) => {
        const stored = {
          id: 99,
          chatId: 1,
          role: ChatMessageRole.Assistant,
          content: 'original',
          status,
        };
        messageRepository.findOne!.mockResolvedValue(stored);
        chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });

        await expect(service.failTurn(99, 7, 'boom')).rejects.toThrow(
          ConflictException,
        );
        expect(stored.status).toBe(status);
        expect(messageRepository.save).not.toHaveBeenCalled();
      },
    );
  });

  describe('failStaleTurns', () => {
    it('fails only Running turns older than the cap with a readable message', async () => {
      messageRepository.query!.mockResolvedValue([[], 2]);

      const before = Date.now();
      const count = await service.failStaleTurns();
      const after = Date.now();

      expect(count).toBe(2);
      const [sql, params] = messageRepository.query!.mock.calls[0] as [
        string,
        [string, string, string, Date],
      ];
      expect(sql).toContain('WHERE status = $3 AND "updatedAt" < $4');
      expect(params[0]).toBe(ChatMessageStatus.Failed);
      expect(params[1]).toContain('Воркер не завершил ответ');
      expect(params[2]).toBe(ChatMessageStatus.Running);
      // The cut-off is taken inside the call, so it lies between "30 min before the call started" and "30 min before it
      // ended" — comparing with `before` alone failed whenever a millisecond ticked in between.
      expect(params[3].getTime()).toBeGreaterThanOrEqual(
        before - 30 * 60 * 1000,
      );
      expect(params[3].getTime()).toBeLessThanOrEqual(after - 30 * 60 * 1000);
    });

    it('does not throw when the query fails', async () => {
      messageRepository.query!.mockRejectedValue(new Error('db down'));

      await expect(service.failStaleTurns()).resolves.toBe(0);
    });

    it('rejects completeTurn on a swept (Failed) turn', async () => {
      messageRepository.findOne!.mockResolvedValue({
        id: 5,
        chatId: 1,
        role: ChatMessageRole.Assistant,
        status: ChatMessageStatus.Failed,
      });
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });

      await expect(service.completeTurn(5, 7, 'late')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('retryTurn', () => {
    const failedReply = {
      id: 99,
      chatId: 1,
      role: ChatMessageRole.Assistant,
      content: '',
      status: ChatMessageStatus.Failed,
      errorMessage: 'Worker was stopped (SIGTERM)',
      progress: null,
    };

    beforeEach(() => {
      chatRepository.findOne!.mockResolvedValue({ id: 1, userId: 7 });
      chatRepository.update = jest.fn().mockResolvedValue(undefined);
      messageRepository.save!.mockImplementation((m) => Promise.resolve(m));
    });

    it('puts the newest failed reply back to pending without its error', async () => {
      messageRepository.findOne!.mockResolvedValue({ ...failedReply });
      messageRepository.find!.mockResolvedValue([{ id: 99 }]);

      const result = await service.retryTurn(99, 7);

      expect(result.status).toBe(ChatMessageStatus.Pending);
      expect(result.errorMessage).toBeNull();
      expect(result.progress).toBeNull();
      expect(chatRepository.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ updatedAt: expect.any(Date) }),
      );
    });

    it.each([
      ChatMessageStatus.Complete,
      ChatMessageStatus.Pending,
      ChatMessageStatus.Running,
    ])('rejects a %s reply with 409', async (status) => {
      messageRepository.findOne!.mockResolvedValue({ ...failedReply, status });

      await expect(service.retryTurn(99, 7)).rejects.toThrow(ConflictException);
      expect(messageRepository.save).not.toHaveBeenCalled();
    });

    it('rejects a failed reply that is not the newest message with 409', async () => {
      messageRepository.findOne!.mockResolvedValue({ ...failedReply });
      messageRepository.find!.mockResolvedValue([{ id: 120 }]);

      await expect(service.retryTurn(99, 7)).rejects.toThrow(ConflictException);
      expect(messageRepository.save).not.toHaveBeenCalled();
    });

    it("throws NotFoundException for another user's message", async () => {
      messageRepository.findOne!.mockResolvedValue({ ...failedReply });
      chatRepository.findOne!.mockResolvedValue(null);

      await expect(service.retryTurn(99, 8)).rejects.toThrow(NotFoundException);
    });

    it('lets claim return the same message with the same history afterwards', async () => {
      messageRepository.findOne!.mockResolvedValue({ ...failedReply });
      messageRepository.find!.mockResolvedValueOnce([{ id: 99 }]);
      const retried = await service.retryTurn(99, 7);

      messageRepository.query!.mockResolvedValue([[{ id: 99 }], 1]);
      messageRepository.findOneByOrFail!.mockResolvedValue({
        ...retried,
        status: ChatMessageStatus.Running,
      });
      chatRepository.findOneByOrFail!.mockResolvedValue({ id: 1, userId: 7 });
      messageRepository.find!.mockResolvedValue([
        {
          id: 98,
          role: ChatMessageRole.User,
          content: 'hi',
          status: ChatMessageStatus.Complete,
        },
        { ...retried, status: ChatMessageStatus.Running },
      ]);

      const claimed = await service.claim(7);

      expect(claimed?.message.id).toBe(99);
      expect(claimed?.history).toEqual([
        { role: ChatMessageRole.User, content: 'hi' },
      ]);
    });
  });
});

describe('ChatService changeModel', () => {
  let service: ChatService;
  let chatRepository: MockRepository<Chat>;
  let messageRepository: MockRepository<ChatMessage>;
  let attachmentRepository: MockRepository<ChatAttachment>;

  beforeEach(async () => {
    chatRepository = createMockRepository<Chat>();
    messageRepository = createMockRepository<ChatMessage>();
    attachmentRepository = createMockRepository<ChatAttachment>();
    attachmentRepository.find!.mockResolvedValue([]);
    messageRepository.count!.mockResolvedValue(0);
    chatRepository.findOne!.mockResolvedValue({
      id: 1,
      userId: 7,
      model: ChatModel.Haiku,
    });
    chatRepository.save!.mockImplementation(async (chat) => chat);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ChatService,
        ChatAttachmentsService,
        { provide: getRepositoryToken(Chat), useValue: chatRepository },
        {
          provide: getRepositoryToken(ChatMessage),
          useValue: messageRepository,
        },
        {
          provide: getRepositoryToken(ChatAttachment),
          useValue: attachmentRepository,
        },
        { provide: FILE_STORE, useValue: new LocalFileStore(UPLOAD_DIR) },
        { provide: ContextService, useValue: { findOwned: jest.fn() } },
        { provide: WorkerService, useValue: { findOwned: jest.fn() } },
        {
          provide: ProviderCredentialsService,
          useValue: { existsFor: jest.fn().mockResolvedValue(true) },
        },
      ],
    }).compile();

    service = module.get(ChatService);
  });

  it('switches between Claude models', async () => {
    const result = await service.changeModel(1, 7, ChatModel.Opus);

    expect(result.model).toBe(ChatModel.Opus);
    expect(chatRepository.save).toHaveBeenCalled();
  });

  it('is refused while a turn is pending or running', async () => {
    messageRepository.count!.mockResolvedValue(1);

    await expect(service.changeModel(1, 7, ChatModel.Opus)).rejects.toThrow(
      BadRequestException,
    );
    expect(chatRepository.save).not.toHaveBeenCalled();
  });

  it('is refused for a non-Claude model when the chat has attachments', async () => {
    attachmentRepository.find!.mockResolvedValue([{ id: 1 }]);

    await expect(service.changeModel(1, 7, ChatModel.Gpt)).rejects.toThrow(
      /вложения/,
    );
    expect(chatRepository.save).not.toHaveBeenCalled();
  });

  it('allows a non-Claude model when there are no attachments', async () => {
    const result = await service.changeModel(1, 7, ChatModel.Gpt);

    expect(result.model).toBe(ChatModel.Gpt);
  });
});
