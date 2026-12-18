
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import express, { Request, Response } from 'express';
import cors from 'cors';

import { handleCounts, handleAddOffDay, handleRemoveOffDay, handleImportDayOffs, handleSendDayOffs } from './counts/handler';
import { handleReport, handlePushReport } from './reports/handler';
import { handleGetSettings, handleSetSettings, handleExportSettingsBundle, handleImportSettingsBundle, handleCheckConnection } from './settings/handler';
import { handlePushSettingsToBridge, handlePullSettingsFromBridge } from './settings/bridge-sync-handler';
import { handleGetProjectDict, handleAddProjectCode, handleRemoveProjectCode } from './reports/project-dict-handler';
import {
  handleListSubscriptionIssues,
  handleInitSubscriptionIssue,
  handleGetSubscriptionDraft,
  handlePushSubscriptionIssue,
  handlePullSubscriptionIssue,
  handlePublishSubscriptionIssue,
  handleGetSubscriptionIssueTime,
  handleCreateManualSubscriptionIssue,
  handleCreateMigrationTask,
  handleRemoveSubscriptionIssue,
  handleResetSubscriptionIssue,
} from './subscription/handler';
import {
  handleGetSubscriptionConfig,
  handleAddTrackedProject,
  handleAddMigration,
  handleRemoveMigration,
  handleRemoveTrackedProject,
  handleAddDictionaryEntry,
  handleRemoveDictionaryEntry,
  handleUpdateDictionaryEntry,
  handleImportDictionary,
  handleAddCommentTemplate,
  handleRemoveCommentTemplate,
  handleSetEncryptionSettings,
  handleGenerateEncryptionKeyPair,
  handleSetAutoStartWorkerModel,
  handleSetLeakScanStrict,
  handleSetLeakScanMode,
} from './subscription/config-handler';
import { handleCreateBacklogIssues, handleGetBacklog, handleListAnalysisModules, handleStartAnalysis } from './subscription/analysis-handler';
import { handlePurgeApply } from './subscription/purge-handler';
import {
  handleAddYearMilestones,
  handleCreateMilestone,
  handleListGroups,
  handleListMilestones,
  handleUpdateMilestone,
} from './milestones/handler';
import { handleMonthLog, handleUndertime } from './timesheet/handler';
import { handleApplyMonthDrafts, handleApplyTimesheetDraft, handleMonthDrafts, handleTimesheetDraft, handleUndoTimesheetDraft } from './timesheet/draft-handler';
import { startAutopilot } from './subscription/autopilot';
import { startUndertimeReminder } from './timesheet/undertime-reminder';
import { handleApplyUpdate, handleForceStopUpdate, handleRollbackUpdate, handleUpdateProgress, handleUpdateStatus } from './updates/handler';
import { corsOrigin, localOnly } from './security/local-only';
import { setupProxy } from '@pipe/protocol/proxy';
import { codeStatus } from './utils/stale-code';

const envPath = join(dirname(fileURLToPath(import.meta.url)), '..', '.env');

if (!existsSync(envPath)) {
  console.warn(
    [
      '⚠️  Файл .env не найден в packages/server — сервер запущен с настройками по умолчанию.',
      '    Скопируйте packages/server/.env.example в packages/server/.env и заполните нужные переменные',
      '    (GITHUB_TOKEN для GitHub-репозиториев, HTTPS_PROXY/HTTP_PROXY за корпоративным прокси и т.д.).',
    ].join('\n'),
  );
}

setupProxy();

const app = express();
const host = process.env.HOST || '127.0.0.1';
const startPort = Number(process.env.PORT) || 4000;

// Set only by the Docker image and the standalone launcher script (run.sh/
// run.bat) — both build the client first and run this as the only process,
// so nothing else needs to agree on a fixed port. Plain `npm run dev`/`npm
// start` keep today's exact behavior (hard-fail on a taken port) because the
// separately-running Vite dev server has its own build-time-baked API URL
// that a silent port change would break.
const clientDistDir = join(dirname(fileURLToPath(import.meta.url)), '../../client/dist');
const isProductionMode = existsSync(join(clientDistDir, 'index.html'));

app.use(cors({ origin: corsOrigin }));
app.use(localOnly());
// Pushing a task can carry screenshots (base64 in the JSON body), far past the default 100 kb.
app.use('/api/subscription/issues', express.json({ limit: '40mb' }));
app.use(express.json());

// Lets the UI warn when the running process is older than the code on disk (see
// utils/stale-code.ts). Plain { type, data } like every other endpoint here.
const codeDirectories = [
  fileURLToPath(new URL('..', import.meta.url)),
  fileURLToPath(new URL('../../shared/dist', import.meta.url)),
  fileURLToPath(new URL('../../../../packages/protocol/dist', import.meta.url)),
];
app.get('/api/version', (_req, res) => {
  res.json({ type: 'message', data: codeStatus(codeDirectories) });
});

app.get('/api/update/status', handleUpdateStatus);
app.get('/api/update/progress', handleUpdateProgress);
app.post('/api/update/apply', handleApplyUpdate);
app.post('/api/update/force', handleForceStopUpdate);
app.post('/api/update/rollback', handleRollbackUpdate);

app.get('/api/counts/:id', handleCounts);
app.post('/api/counts/:id/off-days', handleAddOffDay);
app.delete('/api/counts/:id/off-days/:date', handleRemoveOffDay);
app.post('/api/counts/:id/import-day-offs', handleImportDayOffs);
app.post('/api/counts/:id/send-day-offs', handleSendDayOffs);
app.get('/api/reports', handleReport);
app.post('/api/reports/push-to-bridge', handlePushReport);
app.get('/api/settings', handleGetSettings);
app.post('/api/settings', handleSetSettings);
app.post('/api/settings/check/:target', handleCheckConnection);
app.get('/api/settings/export', handleExportSettingsBundle);
app.post('/api/settings/import', handleImportSettingsBundle);
app.post('/api/settings/bridge-sync/push', handlePushSettingsToBridge);
app.post('/api/settings/bridge-sync/pull', handlePullSettingsFromBridge);
app.get('/api/project-dict', handleGetProjectDict);
app.post('/api/project-dict', handleAddProjectCode);
app.delete('/api/project-dict/:code', handleRemoveProjectCode);

app.get('/api/subscription/issues', handleListSubscriptionIssues);
app.post('/api/subscription/issues/manual', handleCreateManualSubscriptionIssue);
app.post('/api/subscription/issues/:projectId/:iid/init', handleInitSubscriptionIssue);
app.get('/api/subscription/issues/:projectId/:iid/draft', handleGetSubscriptionDraft);
app.post('/api/subscription/issues/:projectId/:iid/push', handlePushSubscriptionIssue);
app.post('/api/subscription/issues/:projectId/:iid/pull', handlePullSubscriptionIssue);
app.post('/api/subscription/issues/:projectId/:iid/publish', handlePublishSubscriptionIssue);
app.post('/api/subscription/issues/:projectId/:iid/reset', handleResetSubscriptionIssue);
app.get('/api/subscription/issues/:projectId/:iid/time', handleGetSubscriptionIssueTime);
app.delete('/api/subscription/issues/:projectId/:iid', handleRemoveSubscriptionIssue);
app.get('/api/subscription/config', handleGetSubscriptionConfig);
app.post('/api/subscription/config/tracked-projects', handleAddTrackedProject);
app.post('/api/subscription/config/migrations', handleAddMigration);
app.delete('/api/subscription/config/migrations/:id', handleRemoveMigration);
app.post('/api/subscription/migration/tasks', handleCreateMigrationTask);
app.delete('/api/subscription/config/tracked-projects/:gitlabProjectId', handleRemoveTrackedProject);
app.post('/api/subscription/config/dictionary', handleAddDictionaryEntry);
app.post('/api/subscription/config/dictionary/import', handleImportDictionary);
app.put('/api/subscription/config/dictionary/:key', handleUpdateDictionaryEntry);
app.delete('/api/subscription/config/dictionary/:key', handleRemoveDictionaryEntry);
app.post('/api/subscription/config/comment-templates', handleAddCommentTemplate);
app.delete('/api/subscription/config/comment-templates/:id', handleRemoveCommentTemplate);
app.put('/api/subscription/config/encryption', handleSetEncryptionSettings);
app.post('/api/subscription/config/encryption/generate', handleGenerateEncryptionKeyPair);
app.put('/api/subscription/config/leak-scan-strict', handleSetLeakScanStrict);
app.put('/api/subscription/config/leak-scan-mode', handleSetLeakScanMode);
app.put('/api/subscription/config/auto-start-worker', handleSetAutoStartWorkerModel);
app.post('/api/subscription/analysis', handleStartAnalysis);
app.get('/api/subscription/analysis/modules/:projectId', handleListAnalysisModules);
app.get('/api/subscription/analysis/:projectId/:iid/backlog', handleGetBacklog);
app.post('/api/subscription/analysis/:projectId/:iid/issues', handleCreateBacklogIssues);
app.post('/api/subscription/purge/apply', handlePurgeApply);

app.get('/api/timesheet/undertime', handleUndertime);
app.get('/api/timesheet/log', handleMonthLog);
app.get('/api/timesheet/draft', handleTimesheetDraft);
app.get('/api/timesheet/draft/month', handleMonthDrafts);
app.post('/api/timesheet/draft/month/apply', handleApplyMonthDrafts);
app.post('/api/timesheet/draft/apply', handleApplyTimesheetDraft);
app.post('/api/timesheet/draft/undo', handleUndoTimesheetDraft);
app.get('/api/gitlab/groups', handleListGroups);
app.get('/api/gitlab/groups/:groupId/milestones', handleListMilestones);
app.post('/api/gitlab/groups/:groupId/milestones', handleCreateMilestone);
app.post('/api/gitlab/groups/:groupId/milestones/year', handleAddYearMilestones);
app.put('/api/gitlab/groups/:groupId/milestones/:milestoneId', handleUpdateMilestone);

if (isProductionMode) {
  app.use(express.static(clientDistDir));
  // Anything that isn't /api/* and isn't a static file falls through to the
  // SPA's own client-side router.
  app.get(/^\/(?!api\/).*/, (req: Request, res: Response) => {
    res.sendFile(join(clientDistDir, 'index.html'));
  });
} else {
  app.get('/', (req: Request, res: Response) => {
    res.json({ message: 'Welcome to the Express + TypeScript Server!' });
  });
}

function startServer(port: number, attemptsLeft: number) {
  const server = app.listen(port, host, () => {
    console.log(`🚀 Сервер запущен: http://${host}:${port}`);
    // Only once this instance actually owns the port: a second copy that
    // loses it must not run its own autopilot first (two of them pull the
    // same result twice — one commit each — before the loser exits).
    startAutopilot();
    startUndertimeReminder();
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'EADDRINUSE') {
      throw err;
    }

    if (isProductionMode && attemptsLeft > 0) {
      console.warn(`Порт ${port} занят, пробую ${port + 1}...`);
      startServer(port + 1, attemptsLeft - 1);
      return;
    }

    console.error(`Порт ${port} уже занят другим процессом. Задайте свободный порт через PORT в packages/server/.env и перезапустите.`);
    process.exit(1);
  });
}

startServer(startPort, 20);
