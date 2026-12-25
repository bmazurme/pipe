import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { ContextModule } from '../context/context.module';
import { StorageModule } from '../storage/storage.module';
import { Job } from '../worker/entities/job.entity';
import { Worker } from '../worker/entities/worker.entity';
import { WorkerModule } from '../worker/worker.module';
import { ChatAttachmentsService } from './chat-attachments.service';
import { ChatSystemFactsService } from './chat-system-facts.service';
import { SystemFactsSources } from './system-facts-sources';
import { ChatToolsController } from './chat-tools.controller';
import { ChatController } from './chat.controller';
import { ChatTurnsController } from './chat-turns.controller';
import { ChatOneShotService } from './chat-oneshot.service';
import { ChatService } from './chat.service';
import { Chat } from './entities/chat.entity';
import { ChatAttachment } from './entities/chat-attachment.entity';
import { ChatMessage } from './entities/chat-message.entity';

@Module({
  imports: [
    AuthModule,
    ContextModule,
    StorageModule,
    WorkerModule,
    TypeOrmModule.forFeature([Chat, ChatMessage, ChatAttachment, Job, Worker]),
  ],
  controllers: [ChatController, ChatTurnsController, ChatToolsController],
  providers: [
    ChatService,
    ChatAttachmentsService,
    ChatSystemFactsService,
    ChatOneShotService,
    SystemFactsSources,
  ],
  // The model router asks a short question of Haiku through a chat of its own; the Habr digest asks its rating of articles the same way.
  // Improve and the boards register their part of the chat's system facts in SystemFactsSources (decision D2).
  exports: [ChatService, ChatOneShotService, SystemFactsSources],
})
export class ChatModule {}
