import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { ChatModel } from '../entities/chat.entity';

// At least one of the two is required; the controller checks that.
export class UpdateChatDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsEnum(ChatModel)
  model?: ChatModel;

  // The chain of spare models (see CreateChatDto); an empty list switches the fallback off.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsEnum(ChatModel, { each: true })
  fallbackModels?: ChatModel[];

  // With model 'custom': which stored key; on a custom chat alone it switches the server.
  @IsOptional()
  @IsInt()
  providerCredentialId?: number;
}
