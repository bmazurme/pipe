import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { ContextService } from '../context/context.service';
import { FILE_STORE } from '../storage/file-store/file-store';
import { ProviderCredentialsService } from '../worker/provider-credentials.service';
import { WorkerService } from '../worker/worker.service';
import { ChatAttachmentsService } from './chat-attachments.service';
import { ChatService } from './chat.service';
import { ChatAttachment } from './entities/chat-attachment.entity';
import { Chat, ChatModel } from './entities/chat.entity';
import { ChatMessage } from './entities/chat-message.entity';

// A chat pinned to a worker capability (today only 'fusion': a live conversation through Fusion 360's MCP tools) —
// needs a Claude model (it is driven from the model's own shell) and a worker that actually has the capability.
describe('ChatService — a chat pinned to a worker capability', () => {
  let service: ChatService;
  const chats = { save: jest.fn(async (chat: object) => ({ id: 1, ...chat })) };
  const messages = { count: jest.fn().mockResolvedValue(0) };
  const worker = { hasEnabledWorkerWith: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    worker.hasEnabledWorkerWith.mockResolvedValue(true);

    const module = await Test.createTestingModule({
      providers: [
        ChatService,
        {
          provide: ChatAttachmentsService,
          useValue: { findByChat: jest.fn().mockResolvedValue([]) },
        },
        { provide: getRepositoryToken(Chat), useValue: chats },
        { provide: getRepositoryToken(ChatMessage), useValue: messages },
        { provide: getRepositoryToken(ChatAttachment), useValue: {} },
        { provide: FILE_STORE, useValue: {} },
        { provide: ContextService, useValue: { findOwned: jest.fn() } },
        { provide: WorkerService, useValue: worker },
        { provide: ProviderCredentialsService, useValue: {} },
      ],
    }).compile();

    service = module.get(ChatService);
  });

  it('refuses a non-Claude model — Fusion is driven from the shell, which only Claude has', async () => {
    await expect(
      service.createChat(7, {
        model: ChatModel.Gpt,
        requiredCapability: 'fusion',
      }),
    ).rejects.toThrow(/требует модель Claude/);
    expect(worker.hasEnabledWorkerWith).not.toHaveBeenCalled();
  });

  it('refuses up front when no enabled worker has the capability, naming where to add one', async () => {
    worker.hasEnabledWorkerWith.mockResolvedValue(false);

    await expect(
      service.createChat(7, {
        model: ChatModel.Sonnet,
        requiredCapability: 'fusion',
      }),
    ).rejects.toThrow(/Нет включённого worker.*Fusion 360.*странице Worker/);
    expect(worker.hasEnabledWorkerWith).toHaveBeenCalledWith(7, 'fusion');
  });

  it('creates the chat and stores the capability when a worker has it', async () => {
    const chat = await service.createChat(7, {
      model: ChatModel.Opus,
      requiredCapability: 'fusion',
    });

    expect(chat).toMatchObject({ requiredCapability: 'fusion' });
  });

  it('an ordinary chat (no capability) never asks about workers at all', async () => {
    await service.createChat(7, { model: ChatModel.Gpt });

    expect(worker.hasEnabledWorkerWith).not.toHaveBeenCalled();
    expect(chats.save).toHaveBeenCalledWith(
      expect.objectContaining({ requiredCapability: null }),
    );
  });
});

describe('CreateChatDto.requiredCapability', () => {
  it('accepts a known capability and rejects an unknown one', async () => {
    const { validate } = await import('class-validator');
    const { plainToInstance } = await import('class-transformer');
    const { CreateChatDto } = await import('./dto/create-chat.dto');

    const good = plainToInstance(CreateChatDto, {
      model: ChatModel.Sonnet,
      requiredCapability: 'fusion',
    });
    const bad = plainToInstance(CreateChatDto, {
      model: ChatModel.Sonnet,
      requiredCapability: 'laser-cutter',
    });

    expect(await validate(good)).toHaveLength(0);
    expect(await validate(bad)).not.toHaveLength(0);
  });
});
