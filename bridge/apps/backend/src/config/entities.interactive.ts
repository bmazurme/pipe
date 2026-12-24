import { Chat } from '../chat/entities/chat.entity';
import { ChatAttachment } from '../chat/entities/chat-attachment.entity';
import { ChatMessage } from '../chat/entities/chat-message.entity';

// Entities of the interactive ring (today only chat, decision D2 of CORE-SPLIT). Checked as that ring's code by module-map.spec.ts.
export const INTERACTIVE_ENTITIES = [Chat, ChatMessage, ChatAttachment];
