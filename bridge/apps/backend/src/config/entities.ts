import { ApiKey } from '../auth/entities/api-key.entity';
import { AuthIdentity } from '../auth/entities/auth-identity.entity';
import { EmergencyKey } from '../auth/entities/emergency-key.entity';
import { RecoveryCode } from '../auth/entities/recovery-code.entity';
import { UserTotp } from '../auth/entities/user-totp.entity';
import { Session } from '../auth/entities/session.entity';
import { BoardAutoUpdateSettings } from '../boards/entities/board-auto-update-settings.entity';
import { BoardReport } from '../boards/entities/board-report.entity';
import { BoardMetric } from '../boards/entities/board-metric.entity';
import { CloudReport } from '../boards/entities/cloud-report.entity';
import { KeyCopyCheck } from '../rotation/entities/key-copy-check.entity';
import { RotationItem } from '../rotation/entities/rotation-item.entity';
import { NasReport } from '../boards/entities/nas-report.entity';
import { RestoreDrill } from '../boards/entities/restore-drill.entity';
import { FailoverRehearsal } from '../boards/entities/failover-rehearsal.entity';
import { UpsReport } from '../boards/entities/ups-report.entity';
import { RouterReport } from '../boards/entities/router-report.entity';
import { RouterReboot } from '../boards/entities/router-reboot.entity';
import { ScriptUpdate } from '../boards/entities/script-update.entity';
import { Chat } from '../chat/entities/chat.entity';
import { ChatAttachment } from '../chat/entities/chat-attachment.entity';
import { ChatMessage } from '../chat/entities/chat-message.entity';
import { Context } from '../context/entities/context.entity';
import { ImproveOutcome } from '../improve/entities/improve-outcome.entity';
import { ImproveRun } from '../improve/entities/improve-run.entity';
import { ImproveSchedule } from '../improve/entities/improve-schedule.entity';
import { ImproveSettings } from '../improve/entities/improve-settings.entity';
import { LabDocumentChunk } from '../lab/entities/lab-document-chunk.entity';
import { LabDigest } from '../lab/entities/lab-digest.entity';
import { LabDigestSettings } from '../lab/entities/lab-digest-settings.entity';
import { LabProject } from '../lab/entities/lab-project.entity';
import { LabRun } from '../lab/entities/lab-run.entity';
import { LabSchedule } from '../lab/entities/lab-schedule.entity';
import { AppLog } from '../logs/entities/app-log.entity';
import { SecurityEvent } from '../security/entities/security-event.entity';
import { ClientHeartbeat } from '../loop/entities/client-heartbeat.entity';
import { DeployRecord } from '../loop/entities/deploy-record.entity';
import { SiteLeader } from '../leader/site-leader.entity';
import { LoopControl } from '../loop/entities/loop-control.entity';
import { LoopEvent } from '../loop/entities/loop-event.entity';
import { LoopRun } from '../loop/entities/loop-run.entity';
import { TaskQuestion } from '../questions/entities/task-question.entity';
import { PurgeEntry } from '../purge/entities/purge-entry.entity';
import { ReportsSettingsBackup } from '../reports-settings/entities/reports-settings-backup.entity';
import { Secret } from '../secrets/entities/secret.entity';
import { TaskCard } from '../tasks/entities/task-card.entity';
import { TaskColumn } from '../tasks/entities/task-column.entity';
import { NotificationSettings } from '../telegram/entities/notification-settings.entity';
import { NotifyDay } from '../telegram/entities/notify-day.entity';
import { NotifyKind } from '../telegram/entities/notify-kind.entity';
import { TelegramOutbox } from '../telegram/entities/telegram-outbox.entity';
import { StoredFile } from '../storage/entities/stored-file.entity';
import { DayOff } from '../time/entities/day-off.entity';
import { TimeReportEntry } from '../time/entities/time-report-entry.entity';
import { User } from '../users/entities/user.entity';
import { LinkAlert } from '../links/entities/link-alert.entity';
import { TelegramChat } from '../telegram/entities/telegram-chat.entity';
import { HabrSettings } from '../habr/entities/habr-settings.entity';
import { HabrArticle } from '../habr/entities/habr-article.entity';
import { VectorEvidence } from '../vector/entities/vector-evidence.entity';
import { VectorForecast } from '../vector/entities/vector-forecast.entity';
import { VectorRepoProposal } from '../vector/entities/vector-repo-proposal.entity';
import { VectorSprintItem } from '../vector/entities/vector-sprint-item.entity';
import { VectorSprint } from '../vector/entities/vector-sprint.entity';
import { VectorQuestion } from '../vector/entities/vector-question.entity';
import { VectorSettings } from '../vector/entities/vector-settings.entity';
import { VectorSignal } from '../vector/entities/vector-signal.entity';
import { VectorSkillOverride } from '../vector/entities/vector-skill-override.entity';
import { VectorSkill } from '../vector/entities/vector-skill.entity';
import { VectorSnapshot } from '../vector/entities/vector-snapshot.entity';
import { VectorSource } from '../vector/entities/vector-source.entity';
import { PromoTelegramTarget } from '../promo/entities/promo-telegram-target.entity';
import { PromoAsset } from '../promo/entities/promo-asset.entity';
import { PromoLandingRelease } from '../promo/entities/promo-landing-release.entity';
import { PromoLandingHit } from '../promo/entities/promo-landing-hit.entity';
import { PromoPost } from '../promo/entities/promo-post.entity';
import { LinkProbe } from '../links/entities/link-probe.entity';
import { VpnConnection } from '../vpn/entities/vpn-connection.entity';
import { VpnProfileToken } from '../vpn/entities/vpn-profile-token.entity';
import { SystemSettings } from '../dashboard/entities/system-settings.entity';
import { ClaudeCredential } from '../worker/entities/claude-credential.entity';
import { CodexCredential } from '../worker/entities/codex-credential.entity';
import { Job } from '../worker/entities/job.entity';
import { LimitAlertState } from '../worker/entities/limit-alert-state.entity';
import { ReminderMarker } from '../reports-release/entities/reminder-marker.entity';
import { RouterSettingsRow } from '../router/entities/router-settings.entity';
import { ProviderCredential } from '../worker/entities/provider-credential.entity';
import { Worker } from '../worker/entities/worker.entity';
import { WorkerHeartbeat } from '../worker/entities/worker-heartbeat.entity';

// Every entity the app uses, in one place. Both the app's DataSource
// (type-orm.config.ts) and the migration CLI's (data-source.ts) read this:
// autoLoadEntities is off, so a TypeOrmModule.forFeature entity that is missing
// here still boots, then fails its first query with EntityMetadataNotFoundError.
// entities.spec.ts checks every forFeature entity is listed.
export const ENTITIES = [
  SystemSettings,
  TaskQuestion,
  BoardReport,
  BoardAutoUpdateSettings,
  NasReport,
  RestoreDrill,
  FailoverRehearsal,
  RotationItem,
  KeyCopyCheck,
  CloudReport,
  UpsReport,
  RouterReport,
  RouterReboot,
  BoardMetric,
  ScriptUpdate,
  User,
  StoredFile,
  PurgeEntry,
  Session,
  ApiKey,
  AuthIdentity,
  EmergencyKey,
  UserTotp,
  RecoveryCode,
  DayOff,
  TimeReportEntry,
  Job,
  Worker,
  ProviderCredential,
  Chat,
  ChatMessage,
  ChatAttachment,
  ClaudeCredential,
  CodexCredential,
  Context,
  VpnConnection,
  VpnProfileToken,
  LinkProbe,
  LinkAlert,
  WorkerHeartbeat,
  LimitAlertState,
  ReminderMarker,
  Secret,
  TaskColumn,
  TaskCard,
  ReportsSettingsBackup,
  LoopControl,
  SiteLeader,
  DeployRecord,
  LoopRun,
  LoopEvent,
  ClientHeartbeat,
  TelegramOutbox,
  NotifyDay,
  NotifyKind,
  NotificationSettings,
  AppLog,
  SecurityEvent,
  ImproveRun,
  ImproveOutcome,
  ImproveSchedule,
  ImproveSettings,
  LabProject,
  LabDigest,
  LabDigestSettings,
  LabSchedule,
  LabRun,
  LabDocumentChunk,
  RouterSettingsRow,
  PromoPost,
  PromoAsset,
  PromoLandingRelease,
  PromoTelegramTarget,
  PromoLandingHit,
  TelegramChat,
  HabrSettings,
  HabrArticle,
  VectorSettings,
  VectorSource,
  VectorEvidence,
  VectorSkill,
  VectorSkillOverride,
  VectorSnapshot,
  VectorQuestion,
  VectorSignal,
  VectorForecast,
  VectorSprint,
  VectorSprintItem,
  VectorRepoProposal,
];
