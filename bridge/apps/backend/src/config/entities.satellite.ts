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
import { ClientHeartbeat } from '../loop/entities/client-heartbeat.entity';
import { DeployRecord } from '../loop/entities/deploy-record.entity';
import { LoopControl } from '../loop/entities/loop-control.entity';
import { LoopEvent } from '../loop/entities/loop-event.entity';
import { LoopRun } from '../loop/entities/loop-run.entity';
import { ReportsSettingsBackup } from '../reports-settings/entities/reports-settings-backup.entity';
import { TaskCard } from '../tasks/entities/task-card.entity';
import { TaskColumn } from '../tasks/entities/task-column.entity';
import { DayOff } from '../time/entities/day-off.entity';
import { TimeReportEntry } from '../time/entities/time-report-entry.entity';
import { LinkAlert } from '../links/entities/link-alert.entity';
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
import { IncomeAsset } from '../income/entities/income-asset.entity';
import { IncomeIdea } from '../income/entities/income-idea.entity';
import { IncomeLlmUsage } from '../income/entities/income-llm-usage.entity';
import { IncomeTelegramMessage } from '../income/entities/income-telegram-message.entity';
import { IncomeGrant } from '../income/entities/income-grant.entity';
import { IncomeSource } from '../income/entities/income-source.entity';
import { IncomeMarketJob } from '../income/entities/income-market-job.entity';
import { IncomeDictionaryEntry } from '../income/entities/income-dictionary-entry.entity';
import { IncomeNote } from '../income/entities/income-note.entity';
import { IncomeSettings } from '../income/entities/income-settings.entity';
import { LinkProbe } from '../links/entities/link-probe.entity';
import { SystemSettings } from '../dashboard/entities/system-settings.entity';
import { ReminderMarker } from '../reports-release/entities/reminder-marker.entity';
import { RouterSettingsRow } from '../router/entities/router-settings.entity';

// Entities of the satellite modules (CORE-SPLIT S0). Checked as satellite code by module-map.spec.ts.
export const SATELLITE_ENTITIES = [
  SystemSettings,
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
  DayOff,
  TimeReportEntry,
  LinkProbe,
  LinkAlert,
  ReminderMarker,
  TaskColumn,
  TaskCard,
  ReportsSettingsBackup,
  LoopControl,
  DeployRecord,
  LoopRun,
  LoopEvent,
  ClientHeartbeat,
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
  IncomeSettings,
  IncomeDictionaryEntry,
  IncomeNote,
  IncomeAsset,
  IncomeIdea,
  IncomeLlmUsage,
  IncomeTelegramMessage,
  IncomeGrant,
  IncomeSource,
  IncomeMarketJob,
];
