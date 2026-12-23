import { Chat, ChatModel } from '../entities/chat.entity';

export class ChatResponseDto {
  id: number;
  model: ChatModel;
  // The key a custom chat runs on, or null.
  providerCredentialId: number | null;
  // The spare models tried in order when the model's provider refuses or runs out (null = none).
  fallbackModels: ChatModel[] | null;
  title: string | null;
  contextName: string | null;
  createdAt: Date;
  updatedAt: Date;

  static fromEntity(chat: Chat): ChatResponseDto {
    return {
      id: chat.id,
      model: chat.model,
      providerCredentialId: chat.providerCredentialId ?? null,
      fallbackModels: chat.fallbackModels ?? null,
      title: chat.title,
      contextName: chat.contextName ?? null,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
    };
  }
}
