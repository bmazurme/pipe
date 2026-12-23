import { BadRequestException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Test, TestingModule } from '@nestjs/testing';
import { Repository } from 'typeorm';

import { UPLOAD_ROOT as UPLOAD_DIR } from '../uploads/upload-files';
import { FILE_STORE } from '../storage/file-store/file-store';
import { LocalFileStore } from '../storage/file-store/local-file-store';
import { ContextService } from '../context/context.service';
import { ProviderCredentialsService } from '../worker/provider-credentials.service';
import { CodexCredentialsService } from '../worker/codex-credentials.service';
import { WorkerService } from '../worker/worker.service';
import { AppLogService } from '../logs/app-log.service';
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

const LIMIT = 'Claude AI usage limit reached|1700000000';

describe('ChatService — the chain of spare models', () => {
  let service: ChatService;
  let chatRepository: MockRepository<Chat>;
  let messageRepository: MockRepository<ChatMessage>;
  let attachmentRepository: MockRepository<ChatAttachment>;
  let codex: { hasUsable: jest.Mock };
  let appLogs: { record: jest.Mock };

  beforeEach(async () => {
    chatRepository = createMockRepository<Chat>();
    messageRepository = createMockRepository<ChatMessage>();
    attachmentRepository = createMockRepository<ChatAttachment>();
    attachmentRepository.find!.mockResolvedValue([]);
    codex = { hasUsable: jest.fn().mockResolvedValue(true) };
    appLogs = { record: jest.fn() };
    messageRepository.save!.mockImplementation((m) => Promise.resolve(m));
    chatRepository.save!.mockImplementation((c) =>
      Promise.resolve({ id: 1, ...c }),
    );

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
        {
          provide: WorkerService,
          useValue: {
            findOwned: jest.fn(),
            hasEnabledWorkerWith: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: ProviderCredentialsService,
          useValue: { existsFor: jest.fn().mockResolvedValue(true) },
        },
        { provide: CodexCredentialsService, useValue: codex },
        { provide: AppLogService, useValue: appLogs },
      ],
    }).compile();

    service = module.get(ChatService);
  });

  const chatOf = (over: Partial<Chat> = {}) =>
    ({
      id: 1,
      userId: 7,
      model: ChatModel.Opus,
      providerCredentialId: null,
      fallbackModels: [ChatModel.Deepseek, ChatModel.Qwen],
      purpose: null,
      requiredCapability: null,
      ...over,
    }) as Chat;

  const running = (over: Partial<ChatMessage> = {}) =>
    ({
      id: 99,
      chatId: 1,
      role: ChatMessageRole.Assistant,
      content: '',
      status: ChatMessageStatus.Running,
      modelOverride: null,
      ...over,
    }) as ChatMessage;

  const fail = async (
    message: ChatMessage,
    chat: Chat,
    error: string = LIMIT,
  ) => {
    messageRepository.findOne!.mockResolvedValue(message);
    chatRepository.findOne!.mockResolvedValue(chat);

    return service.failTurn(99, 7, error);
  };

  describe('failTurn', () => {
    it('puts the turn back to pending on the first spare model when the provider ran out', async () => {
      const result = await fail(running(), chatOf());

      expect(result).toMatchObject({
        status: ChatMessageStatus.Pending,
        errorMessage: null,
        modelOverride: ChatModel.Deepseek,
      });
      expect(appLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'chat.model_fallback',
          meta: expect.objectContaining({
            model: ChatModel.Opus,
            newModel: ChatModel.Deepseek,
          }),
        }),
      );
    });

    it('moves on to the next spare when a spare fails too, and fails for good at the end of the chain', async () => {
      const second = await fail(
        running({ modelOverride: ChatModel.Deepseek }),
        chatOf(),
        'deepseek API error (402): Insufficient Balance',
      );

      expect(second).toMatchObject({
        status: ChatMessageStatus.Pending,
        modelOverride: ChatModel.Qwen,
      });

      const last = await fail(
        running({ modelOverride: ChatModel.Qwen }),
        chatOf(),
        'qwen API error (429): rate limit',
      );

      expect(last.status).toBe(ChatMessageStatus.Failed);
      expect(last.errorMessage).toContain('429');
    });

    it('fails as before when the error is not the provider’s', async () => {
      const result = await fail(running(), chatOf(), 'Tests crashed');

      expect(result.status).toBe(ChatMessageStatus.Failed);
      expect(result.modelOverride).toBeNull();
    });

    it('fails as before for a chat without a chain, and for an internal one', async () => {
      expect(
        (await fail(running(), chatOf({ fallbackModels: null }))).status,
      ).toBe(ChatMessageStatus.Failed);
      expect(
        (await fail(running(), chatOf({ purpose: 'router' }))).status,
      ).toBe(ChatMessageStatus.Failed);
    });

    it('ends the chain for a spare that was taken out of it since', async () => {
      const result = await fail(
        running({ modelOverride: ChatModel.Gpt }),
        chatOf(),
      );

      expect(result.status).toBe(ChatMessageStatus.Failed);
    });

    it('skips a Codex spare with no usable sign-in', async () => {
      codex.hasUsable.mockResolvedValue(false);

      const result = await fail(
        running(),
        chatOf({ fallbackModels: [ChatModel.Gpt, ChatModel.Qwen] }),
      );

      expect(result.modelOverride).toBe(ChatModel.Qwen);
    });

    it('offers only Claude to a chat with attachments', async () => {
      attachmentRepository.find!.mockResolvedValue([{ id: 5 }]);

      const result = await fail(
        running(),
        chatOf({ fallbackModels: [ChatModel.Deepseek, ChatModel.Haiku] }),
      );

      expect(result.modelOverride).toBe(ChatModel.Haiku);
    });

    it('fails when no spare can answer', async () => {
      attachmentRepository.find!.mockResolvedValue([{ id: 5 }]);

      const result = await fail(running(), chatOf());

      expect(result.status).toBe(ChatMessageStatus.Failed);
    });
  });

  describe('claim', () => {
    it('hands the worker the spare model, without a stored key, and leaves the chat as it is', async () => {
      messageRepository.query!.mockResolvedValue([[{ id: 99 }], 1]);
      messageRepository.findOneByOrFail!.mockResolvedValue(
        running({ modelOverride: ChatModel.Deepseek }),
      );
      const chat = chatOf({ providerCredentialId: 4 });
      chatRepository.findOneByOrFail!.mockResolvedValue(chat);
      messageRepository.find!.mockResolvedValue([]);

      const claimed = await service.claim(7);

      expect(claimed?.chat).toMatchObject({
        model: ChatModel.Deepseek,
        providerCredentialId: null,
      });
      expect(chatRepository.save).not.toHaveBeenCalled();
    });
  });

  describe('retryTurn', () => {
    it('starts from the chat’s own model again', async () => {
      messageRepository.findOne!.mockResolvedValue(
        running({
          status: ChatMessageStatus.Failed,
          modelOverride: ChatModel.Qwen,
        }),
      );
      chatRepository.findOne!.mockResolvedValue(chatOf());
      chatRepository.update = jest.fn().mockResolvedValue(undefined);
      messageRepository.find!.mockResolvedValue([{ id: 99 }]);

      const result = await service.retryTurn(99, 7);

      expect(result).toMatchObject({
        status: ChatMessageStatus.Pending,
        modelOverride: null,
      });
    });
  });

  describe('the chain itself', () => {
    it('is kept when a chat is created, and rejected when it repeats the main model', async () => {
      await service.createChat(7, {
        model: ChatModel.Opus,
        fallbackModels: [ChatModel.Deepseek],
      });

      expect(chatRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ fallbackModels: [ChatModel.Deepseek] }),
      );
      await expect(
        service.createChat(7, {
          model: ChatModel.Opus,
          fallbackModels: [ChatModel.Opus],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('must be Claude only for a chat that needs a worker capability', async () => {
      chatRepository.findOne!.mockResolvedValue(
        chatOf({ requiredCapability: 'fusion' }),
      );

      await expect(
        service.setFallbackModels(1, 7, [ChatModel.Deepseek]),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.setFallbackModels(1, 7, [ChatModel.Sonnet]),
      ).resolves.toMatchObject({ fallbackModels: [ChatModel.Sonnet] });
    });

    it('is switched off by an empty list', async () => {
      chatRepository.findOne!.mockResolvedValue(chatOf());

      await expect(service.setFallbackModels(1, 7, [])).resolves.toMatchObject({
        fallbackModels: null,
      });
    });

    it('loses the model the chat is moved to', async () => {
      chatRepository.findOne!.mockResolvedValue(chatOf());
      messageRepository.count!.mockResolvedValue(0);

      const chat = await service.changeModel(1, 7, ChatModel.Deepseek);

      expect(chat.fallbackModels).toEqual([ChatModel.Qwen]);
    });
  });
});
