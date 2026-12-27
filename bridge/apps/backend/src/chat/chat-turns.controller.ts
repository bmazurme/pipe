import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  ParseIntPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { runsOnCodex } from '../worker/codex-models';
import { Response } from 'express';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { MachineOnly } from '../auth/decorators/machine-only.decorator';
import { WorkerKeyAllowed } from '../auth/decorators/worker-key-allowed.decorator';
import { JwtOrApiKeyGuard } from '../auth/guards/jwt-or-api-key.guard';
import { TURN_LEASE_MS } from '../worker/codex-credentials.service';
import { RunCredentialsService } from '../worker/run-credentials.service';
import { WorkersService } from '../worker/workers.service';
import { sendAttachment } from './attachments';
import { ChatAttachmentsService } from './chat-attachments.service';
import {
  ChatSystemFactsService,
  lastUserMessage,
} from './chat-system-facts.service';
import { ChatService } from './chat.service';
import { ChatMessageResponseDto } from './dto/chat-message-response.dto';
import { ClaimedTurnResponseDto } from './dto/claimed-turn-response.dto';
import { CompleteTurnDto } from './dto/complete-turn.dto';
import { FailTurnDto } from './dto/fail-turn.dto';
import { ReportProgressDto } from './dto/report-progress.dto';

// Worker's machine API for chat turns; the browser's routes are in ChatController.
// Chats that exist to ask a model one question run without tools: the router's task-size question, and the Habr digest's rating of article titles — text from
// the internet that must never be able to make a model run a command — Vector's refinement of the owner's skill levels, and Income's ideas (its prompts
// will carry text from job boards and grant pages).
const TOOLLESS_PURPOSES = ['router', 'habr', 'vector', 'income'];

function isToolless(purpose: string | null | undefined): boolean {
  return (
    purpose !== null &&
    purpose !== undefined &&
    TOOLLESS_PURPOSES.includes(purpose)
  );
}

@Controller('api/v1/chat/turns')
@UseGuards(JwtOrApiKeyGuard)
export class ChatTurnsController {
  constructor(
    private readonly chatService: ChatService,
    private readonly chatAttachments: ChatAttachmentsService,
    private readonly workersService: WorkersService,
    private readonly runCredentials: RunCredentialsService,
    // A11; absent in tests that do not exercise it.
    @Optional() private readonly systemFacts?: ChatSystemFactsService,
  ) {}

  @Post('claim')
  @MachineOnly()
  @WorkerKeyAllowed()
  async claim(
    @CurrentUser() currentUser: { id: number; workerId?: number },
    @Res() res: Response,
  ): Promise<void> {
    // A worker added in the UI may be paused or have chat switched off — then it is simply given nothing.
    const mayTake =
      currentUser.workerId === undefined ||
      (await this.workersService.mayTakeChatTurn(currentUser.workerId));
    const worker =
      mayTake && currentUser.workerId !== undefined
        ? await this.workersService.findById(currentUser.workerId)
        : null;
    const claimed = mayTake
      ? await this.chatService.claim(
          currentUser.id,
          worker
            ? {
                id: worker.id,
                version: worker.version ?? null,
                capabilities: worker.capabilities ?? null,
              }
            : null,
        )
      : null;

    // A bare `return null` sends a genuinely empty body (no content-type,
    // nothing for .json() to parse) rather than the JSON text "null" —
    // breaks a client that always calls response.json(). 204 is also the
    // more correct status for "nothing to claim" than 201.
    if (!claimed) {
      res.status(HttpStatus.NO_CONTENT).end();
      return;
    }

    let resolved: Awaited<ReturnType<RunCredentialsService['resolve']>>;

    try {
      resolved = await this.runCredentials.resolve(
        currentUser.id,
        currentUser.workerId,
        claimed.chat.model,
        { providerCredentialId: claimed.chat.providerCredentialId },
        { holder: `chat turn ${claimed.message.id}`, ttlMs: TURN_LEASE_MS },
      );
    } catch (error) {
      // The row is already Running; without this it would stay "thinking" forever.
      await this.chatService
        .failTurn(
          claimed.message.id,
          currentUser.id,
          `Не удалось получить доступ к модели: ${error instanceof Error ? error.message : String(error)}`,
        )
        .catch(() => undefined);
      throw error;
    }

    const { claudeToken, provider, codex } = resolved;

    // A Codex turn needs a free ChatGPT sign-in; another claim may have taken the last one since this turn was offered: it waits again.
    if (runsOnCodex(claimed.chat.model) && !codex) {
      await this.chatService.returnToPending(claimed.message.id);
      res.status(HttpStatus.NO_CONTENT).end();
      return;
    }

    // A11: a question about the system (what broke, explain run N) gets a live snapshot in front of the model — for the owner only, and never for
    // the router's own internal questions. The facts are text; nothing about the turn can change anything.
    const facts =
      claimed.chat.purpose === null || claimed.chat.purpose === undefined
        ? await this.systemFacts?.forMessage(
            currentUser.id,
            lastUserMessage(claimed.history),
          )
        : null;
    const context =
      [claimed.chat.contextText, facts].filter(Boolean).join('\n\n') || null;

    const payload: ClaimedTurnResponseDto = {
      messageId: claimed.message.id,
      chatId: claimed.chat.id,
      model: claimed.chat.model,
      provider,
      claudeToken,
      codex,
      requiredCapability: claimed.chat.requiredCapability,
      context,
      history: claimed.history,
      toolless: isToolless(claimed.chat.purpose),
    };

    res.status(HttpStatus.OK).json(payload);
  }

  // The worker fetches each file of a turn's history here, one request per file.
  @Get(':messageId/attachments/:attachmentId')
  @WorkerKeyAllowed()
  async turnAttachment(
    @Param('messageId', ParseIntPipe) messageId: number,
    @Param('attachmentId', ParseIntPipe) attachmentId: number,
    @CurrentUser() currentUser: { id: number },
    @Res() res: Response,
  ): Promise<void> {
    const attachment = await this.chatAttachments.findAttachmentForTurn(
      messageId,
      attachmentId,
      currentUser.id,
    );

    sendAttachment(res, attachment, this.chatAttachments);
  }

  // The worker's live report of the reply so far; the chat page polls it.
  @Post(':messageId/progress')
  @WorkerKeyAllowed()
  @HttpCode(HttpStatus.NO_CONTENT)
  async reportProgress(
    @Param('messageId', ParseIntPipe) messageId: number,
    @Body() dto: ReportProgressDto,
    @CurrentUser() currentUser: { id: number },
  ): Promise<void> {
    await this.chatService.reportProgress(messageId, currentUser.id, dto.text);
  }

  @Post(':messageId/complete')
  @WorkerKeyAllowed()
  async completeTurn(
    @Param('messageId', ParseIntPipe) messageId: number,
    @Body() dto: CompleteTurnDto,
    @CurrentUser() currentUser: { id: number },
  ): Promise<ChatMessageResponseDto> {
    const message = await this.chatService.completeTurn(
      messageId,
      currentUser.id,
      dto.content,
      dto.reasoning,
    );
    return ChatMessageResponseDto.fromEntity(message);
  }

  @Post(':messageId/fail')
  @WorkerKeyAllowed()
  async failTurn(
    @Param('messageId', ParseIntPipe) messageId: number,
    @Body() dto: FailTurnDto,
    @CurrentUser() currentUser: { id: number },
  ): Promise<ChatMessageResponseDto> {
    const message = await this.chatService.failTurn(
      messageId,
      currentUser.id,
      dto.errorMessage,
    );
    return ChatMessageResponseDto.fromEntity(message);
  }
}
