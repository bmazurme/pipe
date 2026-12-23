import { ChatAttachmentResponseDto } from './chat-attachment-response.dto';
import { ChatAttachment } from '../entities/chat-attachment.entity';
import {
  ChatMessage,
  ChatMessageRole,
  ChatMessageStatus,
} from '../entities/chat-message.entity';

export class ChatMessageResponseDto {
  id: number;
  chatId: number;
  role: ChatMessageRole;
  content: string;
  status: ChatMessageStatus;
  errorMessage: string | null;
  // The partial reply of a running turn, or null.
  progress: string | null;
  // The model's reasoning behind this reply (Claude only), or null.
  reasoning: string | null;
  // The spare model that answers (or answered) this reply because the chat's own model's provider failed, or null.
  modelOverride: string | null;
  attachments: ChatAttachmentResponseDto[];
  createdAt: Date;
  updatedAt: Date;

  static fromEntity(
    message: ChatMessage,
    attachments: ChatAttachment[] = [],
  ): ChatMessageResponseDto {
    return {
      id: message.id,
      chatId: message.chatId,
      role: message.role,
      content: message.content,
      status: message.status,
      errorMessage: message.errorMessage,
      progress:
        message.status === ChatMessageStatus.Running
          ? (message.progress ?? null)
          : null,
      reasoning: message.reasoning,
      modelOverride: message.modelOverride ?? null,
      attachments: attachments.map(ChatAttachmentResponseDto.fromEntity),
      createdAt: message.createdAt,
      updatedAt: message.updatedAt,
    };
  }
}
