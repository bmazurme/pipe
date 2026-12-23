import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThan, Repository } from 'typeorm';

import { isImageAttachment } from './attachments';
import { ChatAttachmentsService } from './chat-attachments.service';
import { ContextService } from '../context/context.service';
import { MAX_CONTEXT_LENGTH } from '../context/context.limits';
import { describeRun, FINISHED_STATUSES } from '../worker/run-history';
import { ProviderCredentialsService } from '../worker/provider-credentials.service';
import { WORKER_CAPABILITY_LABEL } from '../worker/capabilities';
import { claimCustomChatSql } from '../worker/worker-eligibility';
import { CodexCredentialsService } from '../worker/codex-credentials.service';
import { WorkerService } from '../worker/worker.service';
import { ClaimedTurnHistoryEntry } from './dto/claimed-turn-response.dto';
import { CreateChatDto } from './dto/create-chat.dto';
import { runsOnCodex } from '../worker/codex-models';
import { Chat, ChatModel } from './entities/chat.entity';
import { ChatAttachment } from './entities/chat-attachment.entity';
import {
  ChatMessage,
  ChatMessageRole,
  ChatMessageStatus,
} from './entities/chat-message.entity';
import { MAX_ERROR_MESSAGE_LENGTH, MAX_PROGRESS_LENGTH } from './chat.limits';
import { redactChatText } from '../logs/redact';
import { AppLogService } from '../logs/app-log.service';
import {
  isProviderUnavailable,
  whyFallbackChainInvalid,
} from '../worker/model-fallback';
import { LeaderOnly } from '../leader/leader-only.decorator';

// A turn that has been Running longer than this is assumed lost (worker died or the claim response never arrived).
export const STALE_TURN_MS = 30 * 60 * 1000;
export const STALE_TURN_MESSAGE =
  'Воркер не завершил ответ — отправьте сообщение ещё раз';

function isClaudeChatModel(model: string): boolean {
  return (
    model === ChatModel.Sonnet ||
    model === ChatModel.Opus ||
    model === ChatModel.Haiku
  );
}

// Everything ChatResponseDto returns — the encrypted contextText is left out of lists.
const LIST_COLUMNS = [
  'id',
  'userId',
  'model',
  'providerCredentialId',
  'fallbackModels',
  'title',
  'contextName',
  'createdAt',
  'updatedAt',
] as const satisfies readonly (keyof Chat)[];

@Injectable()
export class ChatService {
  constructor(
    @InjectRepository(Chat)
    private readonly chatRepository: Repository<Chat>,
    @InjectRepository(ChatMessage)
    private readonly messageRepository: Repository<ChatMessage>,
    private readonly contextService: ContextService,
    private readonly workerService: WorkerService,
    private readonly providerCredentials: ProviderCredentialsService,
    private readonly chatAttachments: ChatAttachmentsService,
    @Optional() private readonly codexCredentials?: CodexCredentialsService,
    @Optional() private readonly appLogs?: AppLogService,
  ) {}

  private readonly logger = new Logger(ChatService.name);

  // A custom chat names the stored key of the server it runs on, which must be the owner's own custom key; any other model has none.
  private async customKeyFor(
    userId: number,
    model: ChatModel,
    providerCredentialId: number | undefined | null,
  ): Promise<number | null> {
    if (model !== ChatModel.Custom) return null;

    if (
      providerCredentialId === undefined ||
      providerCredentialId === null ||
      !(await this.providerCredentials.existsFor(
        providerCredentialId,
        userId,
        'custom',
      ))
    ) {
      throw new BadRequestException(
        'Для своей модели нужен ключ сервера, на котором она работает',
      );
    }

    return providerCredentialId;
  }

  // The chain of spare models for a chat on `model` (model-fallback.ts rules); a chat that needs a worker capability (a shell with MCP tools) can
  // only be answered by Claude, so its spare models are Claude too.
  private assertFallbackChain(
    model: ChatModel,
    chain: readonly ChatModel[],
    requiredCapability: string | null,
  ): void {
    const why = whyFallbackChainInvalid(model, chain);

    if (why !== null) {
      throw new BadRequestException(why);
    }
    if (requiredCapability && !chain.every(isClaudeChatModel)) {
      throw new BadRequestException(
        'У этого чата только модели Claude: запасные тоже должны быть Claude (Sonnet, Opus или Haiku)',
      );
    }
  }

  async createChat(
    userId: number,
    dto: CreateChatDto,
    purpose: string | null = null,
  ): Promise<Chat> {
    // Snapshot, like a Worker job: the chat keeps its own copy of the text.
    const context =
      dto.contextId === undefined || dto.contextId === null
        ? null
        : await this.contextService.findOwned(dto.contextId, userId);

    const providerCredentialId = await this.customKeyFor(
      userId,
      dto.model,
      dto.providerCredentialId,
    );

    // A Codex chat runs only on one of the account's ChatGPT sign-ins: without any its turns would wait forever.
    if (
      runsOnCodex(dto.model) &&
      this.codexCredentials &&
      !(await this.codexCredentials.hasUsable(userId))
    ) {
      throw new BadRequestException(
        'Нет рабочего входа Codex: загрузите auth.json (codex login → Sign in with ChatGPT) на странице Worker',
      );
    }

    // A chat pinned to a worker capability (today only 'fusion') is driven from the model's own shell (its MCP tools) — only Claude has one;
    // and better a clear answer now than turns that wait forever for a worker that does not exist.
    if (dto.requiredCapability) {
      const label =
        WORKER_CAPABILITY_LABEL[
          dto.requiredCapability as keyof typeof WORKER_CAPABILITY_LABEL
        ];

      if (
        dto.model !== ChatModel.Sonnet &&
        dto.model !== ChatModel.Opus &&
        dto.model !== ChatModel.Haiku
      ) {
        throw new BadRequestException(
          `${label} требует модель Claude (Sonnet, Opus или Haiku) — ей нужна оболочка`,
        );
      }
      if (
        !(await this.workerService.hasEnabledWorkerWith(
          userId,
          dto.requiredCapability,
        ))
      ) {
        throw new BadRequestException(
          `Нет включённого worker с ${label} — добавьте его на странице Worker`,
        );
      }
    }

    const fallbackModels = dto.fallbackModels ?? [];

    this.assertFallbackChain(
      dto.model,
      fallbackModels,
      dto.requiredCapability ?? null,
    );

    return this.chatRepository.save({
      userId,
      model: dto.model,
      providerCredentialId,
      fallbackModels: fallbackModels.length > 0 ? fallbackModels : null,
      title: null,
      purpose,
      requiredCapability: dto.requiredCapability ?? null,
      ...(context
        ? { contextName: context.name, contextText: context.content }
        : {}),
    });
  }

  // Adds the outcome of a finished Worker job (status, error, the end of its log) to the chat's context snapshot, so the
  // model sees it from the next turn on. Same snapshot rule as createChat: later changes to the job do not reach the chat.
  async attachRunResult(
    chatId: number,
    userId: number,
    jobId: number,
  ): Promise<Chat> {
    const chat = await this.findOwnedChat(chatId, userId);
    const job = await this.workerService.findOwned(jobId, userId);

    if (!FINISHED_STATUSES.includes(job.status)) {
      throw new ConflictException('The job has not finished yet');
    }

    const block = describeRun(job);
    const existing = chat.contextText?.trim() ?? '';

    if (existing.includes(`Run #${job.id} (`)) {
      throw new ConflictException('This run is already attached to the chat');
    }

    const text = existing ? `${existing}\n\n${block}` : block;

    if (text.length > MAX_CONTEXT_LENGTH) {
      throw new BadRequestException(
        `The chat's context would exceed ${MAX_CONTEXT_LENGTH} characters`,
      );
    }

    const label = `запуск #${job.id}`;
    chat.contextText = text;
    chat.contextName = (
      chat.contextName ? `${chat.contextName} + ${label}` : `Запуск #${job.id}`
    ).slice(0, 255);

    return this.chatRepository.save(chat);
  }

  async findAllByUser(userId: number, q?: string): Promise<Chat[]> {
    if (q !== undefined) {
      // Escape LIKE wildcards so `%`, `_` and `\` in the input match literally.
      const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;

      return this.chatRepository
        .createQueryBuilder('chat')
        .select(LIST_COLUMNS.map((c) => `chat.${c}`))
        .where('chat.userId = :userId', { userId })
        .andWhere(
          `(chat.title ILIKE :pattern OR EXISTS (SELECT 1 FROM chat_messages m WHERE m."chatId" = chat.id AND m.content ILIKE :pattern))`,
          { pattern },
        )
        .andWhere('chat.purpose IS NULL')
        .orderBy('chat.updatedAt', 'DESC')
        .getMany();
    }

    return this.chatRepository.find({
      select: [...LIST_COLUMNS],
      // Internal one-question chats (purpose `router`, `habr`) live a minute or two and are not the owner's conversations.
      where: { userId, purpose: IsNull() },
      order: { updatedAt: 'DESC' },
    });
  }

  // Ownership check that does not load (and decrypt) the chat's context snapshot.
  private async assertOwnedChat(id: number, userId: number): Promise<void> {
    const chat = await this.chatRepository.findOne({
      select: ['id'],
      where: { id, userId },
    });

    if (!chat) {
      throw new NotFoundException('Chat not found');
    }
  }

  async findOwnedChat(id: number, userId: number): Promise<Chat> {
    const chat = await this.chatRepository.findOne({ where: { id, userId } });

    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    return chat;
  }

  async renameChat(id: number, userId: number, title: string): Promise<Chat> {
    const chat = await this.findOwnedChat(id, userId);
    chat.title = title;
    return this.chatRepository.save(chat);
  }

  // The model is read fresh at every claim, so switching only affects turns claimed afterwards.
  async changeModel(
    id: number,
    userId: number,
    requestedModel: ChatModel | undefined,
    providerCredentialId?: number,
  ): Promise<Chat> {
    const chat = await this.findOwnedChat(id, userId);
    // A key sent alone moves a custom chat to another server; it means nothing for any other model.
    const model = requestedModel ?? chat.model;

    const inFlight = await this.messageRepository.count({
      where: {
        chatId: chat.id,
        role: ChatMessageRole.Assistant,
        status: In([ChatMessageStatus.Pending, ChatMessageStatus.Running]),
      },
    });
    if (inFlight > 0) {
      throw new BadRequestException(
        'Нельзя сменить модель, пока чат отвечает на сообщение',
      );
    }

    const isClaude =
      model === ChatModel.Sonnet ||
      model === ChatModel.Opus ||
      model === ChatModel.Haiku;
    if (!isClaude) {
      const attachments = await this.chatAttachments.findByChat(chat.id);
      if (attachments.length > 0) {
        throw new BadRequestException(
          'В чате есть вложения: их поддерживают только модели Claude (Sonnet, Opus или Haiku)',
        );
      }
    }

    chat.providerCredentialId = await this.customKeyFor(
      userId,
      model,
      providerCredentialId ??
        (model === chat.model ? chat.providerCredentialId : undefined),
    );
    chat.model = model;
    // The new main model is no spare for itself.
    if (chat.fallbackModels?.includes(model)) {
      const rest = chat.fallbackModels.filter((spare) => spare !== model);

      chat.fallbackModels = rest.length > 0 ? rest : null;
    }
    return this.chatRepository.save(chat);
  }

  // The chain of spare models of a chat (empty list = none); used from the next failed turn on.
  async setFallbackModels(
    id: number,
    userId: number,
    chain: ChatModel[],
  ): Promise<Chat> {
    const chat = await this.findOwnedChat(id, userId);

    this.assertFallbackChain(chat.model, chain, chat.requiredCapability);
    chat.fallbackModels = chain.length > 0 ? chain : null;

    return this.chatRepository.save(chat);
  }

  async removeChat(id: number, userId: number): Promise<void> {
    const chat = await this.findOwnedChat(id, userId);
    // The rows go with the chat (ON DELETE CASCADE), the files on disk do not.
    const attachments = await this.chatAttachments.findByChat(chat.id);

    // chat_messages.chatId has an ON DELETE CASCADE FK (see the
    // AddChats migration) — no need to delete messages separately.
    await this.chatRepository.delete(chat.id);
    await Promise.all(
      attachments.map((a) => this.chatAttachments.deleteFile(a)),
    );
  }

  // `updatedAfter` lets a page that already has the thread poll for only what changed since
  // (a new message, or an existing one whose `progress`/`status`/`content` moved) instead of the
  // whole history every second (see chatApi's listMessages) — every write to a message bumps its
  // `updatedAt`, so nothing changed can be missed; messages are never individually deleted (only
  // a whole chat, cascading), so there is no "gone but still cached" case to handle on top of it.
  async listMessages(
    chatId: number,
    userId: number,
    updatedAfter?: Date,
  ): Promise<ChatMessage[]> {
    await this.assertOwnedChat(chatId, userId);

    return this.messageRepository.find({
      where: {
        chatId,
        ...(updatedAfter ? { updatedAt: MoreThan(updatedAfter) } : {}),
      },
      order: { createdAt: 'ASC' },
    });
  }

  // Nothing else ever leaves Running except completeTurn/failTurn, so a turn
  // whose worker died would otherwise stay "thinking" forever.
  @Interval(5 * 60 * 1000)
  @LeaderOnly()
  async failStaleTurns(): Promise<number> {
    try {
      const cutoff = new Date(Date.now() - STALE_TURN_MS);
      const [, count]: [unknown, number] = await this.messageRepository.query(
        `UPDATE chat_messages SET status = $1, "errorMessage" = $2, "updatedAt" = now()
         WHERE status = $3 AND "updatedAt" < $4`,
        [
          ChatMessageStatus.Failed,
          STALE_TURN_MESSAGE,
          ChatMessageStatus.Running,
          cutoff,
        ],
      );

      if (count > 0) this.logger.log(`Failed ${count} stale chat turns`);

      return count;
    } catch (error) {
      this.logger.warn(
        `Stale chat turn sweep failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return 0;
    }
  }

  // Saves the user's message and its paired pending assistant reply in one
  // call — this is what lets the frontend show a "thinking" state
  // immediately, without a second round trip to create the placeholder.
  async sendMessage(
    chatId: number,
    userId: number,
    content: string,
    attachmentIds: number[] = [],
  ): Promise<{
    userMessage: ChatMessage;
    assistantMessage: ChatMessage;
    attachments: ChatAttachment[];
  }> {
    const chat = await this.findOwnedChat(chatId, userId);

    // Checked before anything is saved, so a bad id never leaves a message behind.
    const attachments = await this.chatAttachments.takeUnsent(
      chatId,
      userId,
      attachmentIds,
    );

    const userMessage = await this.messageRepository.save({
      chatId,
      role: ChatMessageRole.User,
      // A key pasted into a chat does not stay in the history (nor reach the model, which is given the history).
      content: redactChatText(content),
      status: ChatMessageStatus.Complete,
    });

    const assistantMessage = await this.messageRepository.save({
      chatId,
      role: ChatMessageRole.Assistant,
      content: '',
      status: ChatMessageStatus.Pending,
    });

    await this.chatAttachments.markSent(attachments, userMessage.id);

    // Bumps updatedAt so findAllByUser's "most recently active first" order
    // reflects this chat just having gotten a new message.
    await this.chatRepository.save(chat);

    return { userMessage, assistantMessage, attachments };
  }

  // Atomically takes the oldest pending assistant message across all of
  // this account's chats — same FOR UPDATE SKIP LOCKED pattern as
  // WorkerService.claim, so two worker processes never claim the same turn.
  // `worker` is the one asking (null: a legacy worker on a personal API key). A custom chat goes only to a managed worker that knows
  // the model and is allowed by the chat's key — the same rule as for a job (worker-eligibility.ts).
  async claim(
    userId: number,
    worker: {
      id: number;
      version: string | null;
      capabilities?: string[] | null;
    } | null = null,
  ): Promise<{
    message: ChatMessage;
    chat: Chat;
    history: ClaimedTurnHistoryEntry[];
  } | null> {
    // node-postgres's driver (via TypeORM's Repository.query) returns
    // [rows, affectedCount] for an UPDATE/INSERT/DELETE — even one with a
    // RETURNING clause — not a flat rows array the way a plain SELECT does.
    // Indexing straight into the result ([0]?.id) silently reads the rows
    // array itself as if it were the first row, always finding no `.id` and
    // reporting "nothing to claim" even though the UPDATE just committed.
    const params: unknown[] = [
      ChatMessageStatus.Running,
      ChatMessageStatus.Pending,
      userId,
    ];
    const eligibility = claimCustomChatSql(worker, params);
    const [rows]: [{ id: number }[], number] =
      await this.messageRepository.query(
        `UPDATE chat_messages SET status = $1, "updatedAt" = now()
       WHERE id = (
         SELECT cm.id FROM chat_messages cm
         INNER JOIN chats c ON c.id = cm."chatId"
         WHERE cm.status = $2 AND c."userId" = $3${eligibility}
         ORDER BY cm."createdAt" ASC LIMIT 1 FOR UPDATE OF cm SKIP LOCKED
       )
       RETURNING id`,
        params,
      );

    const claimedId = rows[0]?.id;
    if (claimedId === undefined) return null;

    const message = await this.messageRepository.findOneByOrFail({
      id: claimedId,
    });
    const chat = await this.chatRepository.findOneByOrFail({
      id: message.chatId,
    });

    // A spare model answers this turn (its provider failed the chat's own model): the worker is told that one — in this copy only, the chat
    // keeps its model — and it has no stored key of its own (a custom server is never a spare).
    if (message.modelOverride) {
      chat.model = message.modelOverride as ChatModel;
      chat.providerCredentialId = null;
    }

    const priorMessages = await this.messageRepository.find({
      where: { chatId: message.chatId },
      order: { createdAt: 'ASC' },
    });

    // Only Complete messages: the claimed message is Running, and
    // Pending/Failed assistant placeholders have empty content, which
    // providers such as Anthropic reject.
    const completed = priorMessages.filter(
      (m) => m.status === ChatMessageStatus.Complete,
    );
    const attachments = await this.chatAttachments.attachmentsByMessage(
      completed.map((m) => m.id),
    );

    const history: ClaimedTurnHistoryEntry[] = completed.map((m) => {
      const files = attachments.get(m.id) ?? [];

      return {
        role: m.role,
        content: m.content,
        ...(files.length > 0
          ? {
              attachments: files.map((a) => ({
                id: a.id,
                name: a.originalName,
                size: a.size,
                isImage: isImageAttachment(a.originalName),
              })),
            }
          : {}),
      };
    });

    return { message, chat, history };
  }

  /** A turn claimed a moment ago that cannot run now after all (a Codex turn whose sign-in another claim took): pending again. */
  async returnToPending(messageId: number): Promise<void> {
    await this.messageRepository.update(
      { id: messageId, status: ChatMessageStatus.Running },
      { status: ChatMessageStatus.Pending },
    );
  }

  private async findOwnedMessage(
    messageId: number,
    userId: number,
  ): Promise<ChatMessage> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    await this.assertOwnedChat(message.chatId, userId);

    return message;
  }

  // claim() is the only place that sets Running, so a turn report is only
  // valid for an assistant message in that state — anything else is a wrong
  // id (a user message) or a late/duplicate report for a finished turn.
  private async findRunningAssistantMessage(
    messageId: number,
    userId: number,
  ): Promise<ChatMessage> {
    const message = await this.findOwnedMessage(messageId, userId);

    if (message.role !== ChatMessageRole.Assistant) {
      throw new BadRequestException('Message is not an assistant message');
    }
    if (message.status !== ChatMessageStatus.Running) {
      throw new ConflictException('Message is not awaiting a turn result');
    }

    return message;
  }

  // What the model has written so far, from the worker, while the turn runs. Only a Running turn takes it (a late report
  // after the turn finished is dropped, not an error to the worker), and it counts as a sign of life for the stale sweep.
  async reportProgress(
    messageId: number,
    userId: number,
    text: string,
  ): Promise<void> {
    const message = await this.findOwnedMessage(messageId, userId);

    if (
      message.role !== ChatMessageRole.Assistant ||
      message.status !== ChatMessageStatus.Running
    ) {
      return;
    }

    await this.messageRepository.update(
      { id: messageId, status: ChatMessageStatus.Running },
      { progress: redactChatText(text).slice(0, MAX_PROGRESS_LENGTH) },
    );
  }

  async completeTurn(
    messageId: number,
    userId: number,
    content: string,
    reasoning?: string | null,
  ): Promise<ChatMessage> {
    const message = await this.findRunningAssistantMessage(messageId, userId);

    message.content = redactChatText(content);
    message.progress = null;
    message.reasoning = reasoning ? redactChatText(reasoning) : null;
    message.status = ChatMessageStatus.Complete;

    return this.messageRepository.save(message);
  }

  async failTurn(
    messageId: number,
    userId: number,
    errorMessage?: string,
  ): Promise<ChatMessage> {
    const message = await this.findRunningAssistantMessage(messageId, userId);

    message.status = ChatMessageStatus.Failed;
    message.errorMessage =
      errorMessage === undefined
        ? null
        : redactChatText(errorMessage).slice(-MAX_ERROR_MESSAGE_LENGTH);
    message.progress = null;

    const failed = await this.messageRepository.save(message);

    return (await this.fallbackAfterProviderFailure(failed)) ?? failed;
  }

  // The chain of spare models (Chat.fallbackModels): a turn that failed because its model's provider refused or ran out (isProviderUnavailable)
  // goes back to Pending with the next spare model of the chain as `modelOverride`, and the normal claim takes it with the same history and
  // attachments. The chain is walked forward only, so a turn cannot circle; a spare that cannot answer (no usable Codex sign-in; a non-Claude
  // model when the chat has attachments) is skipped. A chat's internal purpose (the router) never falls back. Never throws.
  private async fallbackAfterProviderFailure(
    message: ChatMessage,
  ): Promise<ChatMessage | null> {
    try {
      if (
        message.status !== ChatMessageStatus.Failed ||
        !isProviderUnavailable(message)
      ) {
        return null;
      }

      const chat = await this.chatRepository.findOne({
        where: { id: message.chatId },
      });
      const chain = chat?.fallbackModels ?? [];

      if (!chat || chat.purpose !== null || chain.length === 0) return null;

      // Where this turn is on the chain: not yet on it (the chat's own model failed), or on a spare (a spare that is no longer in the chain
      // ends it).
      const at =
        message.modelOverride === null
          ? -1
          : chain.indexOf(message.modelOverride as ChatModel);

      if (message.modelOverride !== null && at === -1) return null;

      const onlyClaude =
        chat.requiredCapability !== null ||
        (await this.chatAttachments.findByChat(chat.id)).length > 0;

      for (const next of chain.slice(at + 1)) {
        if (onlyClaude && !isClaudeChatModel(next)) continue;
        if (
          runsOnCodex(next) &&
          this.codexCredentials &&
          !(await this.codexCredentials.hasUsable(chat.userId))
        ) {
          continue;
        }

        const failedOn = message.modelOverride ?? chat.model;

        message.status = ChatMessageStatus.Pending;
        message.errorMessage = null;
        message.progress = null;
        message.modelOverride = next;

        const saved = await this.messageRepository.save(message);

        void this.appLogs?.record({
          level: 'warn',
          source: 'system',
          event: 'chat.model_fallback',
          message: `Chat ${chat.id} turn ${message.id} failed on ${failedOn}'s provider and goes to ${next}`,
          meta: {
            chatId: chat.id,
            messageId: message.id,
            model: failedOn,
            newModel: next,
          },
        });

        return saved;
      }

      return null;
    } catch (error) {
      this.logger.warn(
        `Chat fallback of turn ${message.id} skipped: ${error instanceof Error ? error.message : String(error)}`,
      );

      return null;
    }
  }

  // Re-runs the newest reply of a chat if it failed: the same message goes back to Pending, so the normal claim
  // takes it with the same history and attachments. Older replies stay as they are (a later question follows them).
  async retryTurn(messageId: number, userId: number): Promise<ChatMessage> {
    const message = await this.findOwnedMessage(messageId, userId);

    if (message.role !== ChatMessageRole.Assistant) {
      throw new BadRequestException('Message is not an assistant message');
    }
    if (message.status !== ChatMessageStatus.Failed) {
      throw new ConflictException('Only a failed reply can be retried');
    }

    const [newest] = await this.messageRepository.find({
      where: { chatId: message.chatId },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: 1,
    });

    if (newest?.id !== message.id) {
      throw new ConflictException('Only the last reply can be retried');
    }

    message.status = ChatMessageStatus.Pending;
    message.errorMessage = null;
    message.progress = null;
    // The owner's own retry starts from the chat's model again.
    message.modelOverride = null;
    const saved = await this.messageRepository.save(message);

    await this.chatRepository.update(message.chatId, {
      updatedAt: new Date(),
    });

    return saved;
  }
}
