import { ApiKey } from '../auth/entities/api-key.entity';
import { Chat } from '../chat/entities/chat.entity';
import { ChatAttachment } from '../chat/entities/chat-attachment.entity';
import { ChatMessage } from '../chat/entities/chat-message.entity';
import { AuthIdentity } from '../auth/entities/auth-identity.entity';
import { EmergencyKey } from '../auth/entities/emergency-key.entity';
import { RecoveryCode } from '../auth/entities/recovery-code.entity';
import { UserTotp } from '../auth/entities/user-totp.entity';
import { Session } from '../auth/entities/session.entity';
import { Context } from '../context/entities/context.entity';
import { AppLog } from '../logs/entities/app-log.entity';
import { SecurityEvent } from '../security/entities/security-event.entity';
import { SiteLeader } from '../leader/site-leader.entity';
import { TaskQuestion } from '../questions/entities/task-question.entity';
import { PurgeEntry } from '../purge/entities/purge-entry.entity';
import { Secret } from '../secrets/entities/secret.entity';
import { NotificationSettings } from '../telegram/entities/notification-settings.entity';
import { NotifyDay } from '../telegram/entities/notify-day.entity';
import { NotifyKind } from '../telegram/entities/notify-kind.entity';
import { TelegramOutbox } from '../telegram/entities/telegram-outbox.entity';
import { StoredFile } from '../storage/entities/stored-file.entity';
import { User } from '../users/entities/user.entity';
import { TelegramChat } from '../telegram/entities/telegram-chat.entity';
import { VpnConnection } from '../vpn/entities/vpn-connection.entity';
import { VpnProfileToken } from '../vpn/entities/vpn-profile-token.entity';
import { ClaudeCredential } from '../worker/entities/claude-credential.entity';
import { CodexCredential } from '../worker/entities/codex-credential.entity';
import { Job } from '../worker/entities/job.entity';
import { LimitAlertState } from '../worker/entities/limit-alert-state.entity';
import { ProviderCredential } from '../worker/entities/provider-credential.entity';
import { Worker } from '../worker/entities/worker.entity';
import { WorkerHeartbeat } from '../worker/entities/worker-heartbeat.entity';

// Entities of the core modules (CORE-SPLIT S0): sign-in, the parcel relay, Worker jobs, alerts. Only core modules may be imported here —
// module-map.spec.ts checks it, because this file counts as core code.
export const CORE_ENTITIES = [
  TaskQuestion,
  User,
  StoredFile,
  PurgeEntry,
  Session,
  ApiKey,
  AuthIdentity,
  EmergencyKey,
  UserTotp,
  RecoveryCode,
  Job,
  Worker,
  ProviderCredential,
  ClaudeCredential,
  CodexCredential,
  Context,
  VpnConnection,
  VpnProfileToken,
  WorkerHeartbeat,
  LimitAlertState,
  Secret,
  SiteLeader,
  TelegramOutbox,
  NotifyDay,
  NotifyKind,
  NotificationSettings,
  AppLog,
  SecurityEvent,
  TelegramChat,
  // chat (decision D2 of CORE-SPLIT: the chat is core)
  Chat,
  ChatMessage,
  ChatAttachment,
];
