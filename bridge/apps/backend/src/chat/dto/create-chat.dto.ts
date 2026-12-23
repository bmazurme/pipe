import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
} from 'class-validator';

import { WORKER_CAPABILITIES } from '../../worker/capabilities';
import { ChatModel } from '../entities/chat.entity';

export class CreateChatDto {
  @IsEnum(ChatModel)
  model: ChatModel;

  // For a custom model: the stored key of the server to run on (required there, ignored otherwise).
  @IsOptional()
  @IsInt()
  providerCredentialId?: number;

  // Spare models, in order: when a turn fails because the model's provider refused or ran out (a limit, no credit, a rejected key), the next one
  // answers it. Up to 3, named models only (not «custom»), none repeated. Absent = no fallback.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsEnum(ChatModel, { each: true })
  fallbackModels?: ChatModel[];

  // A saved Context to attach; its text is snapshotted into the chat at creation.
  @IsOptional()
  @IsInt()
  contextId?: number;

  // A worker capability this chat needs (today only 'fusion': a live conversation through Fusion 360's MCP tools).
  @IsOptional()
  @IsIn(WORKER_CAPABILITIES)
  requiredCapability?: string;
}
