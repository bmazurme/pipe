import { createApi, retry } from '@reduxjs/toolkit/query/react';
import type {
  CommentTemplateType,
  BacklogType,
  ConnectionCheckResultType,
  ConnectionCheckTarget,
  CreateBacklogIssuesPayload,
  CreateBacklogIssuesResult,
  CreateMigrationTaskPayload,
  MigrationProjectType,
  CreateManualSubscriptionIssuePayload,
  DateType,
  DictionaryEntryType,
  EncryptionSettingsType,
  ProjectDictType,
  PurgeApplyPayload,
  PurgeApplyResultType,
  PushReportPayload,
  ReportType,
  SettingsBundleType,
  SettingsType,
  StreamEvent,
  SubscriptionConfigType,
  SubscriptionDraftType,
  AnalysisModulesType,
  StartAnalysisPayload,
  WorkerModelType,
  SubscriptionIssueType,
  SubscriptionPublishPayload,
  DayOffsSendResultType,
  UpdateProgressType,
  UpdateStatusType,
  SubscriptionPushPayload,
  SubscriptionStateEntryType,
  TrackedProjectType,
  LeakScanModeType,
  GitlabGroupType,
  GitlabMilestoneType,
  MilestoneInputType,
  MilestoneUpdateType,
  YearMilestonesResultType,
  UpdateForceResultType,
  UndertimeType,
  TimesheetDraftType,
  TimesheetApplyEntryType,
  TimesheetApplyResultType,
  TimesheetUndoResultType,
  TimesheetMonthDraftType,
  TimesheetMonthLogType,
  TimesheetMonthApplyResultType,
} from '@reports/shared';

import baseQuery from '../../base-query';

export const baseQueryWithRetry = retry(baseQuery, { maxRetries: 0 });

/**
 * The API answers with HTTP 200 even for failures, marking them via `type: 'error'`.
 * Throwing here turns them into regular RTK Query errors so the UI can show them.
 */
export type ServerCodeStatus = { startedAt: string; newestChangeAt: string | null; stale: boolean };

const unwrap = <T>(fallbackMessage: string) => (response: StreamEvent): T => {
  if (response?.type === 'error') {
    throw new Error(typeof response.data === 'string' ? response.data : fallbackMessage);
  }

  return response?.data as T;
};

const reportsApi = createApi({
  reducerPath: 'reportsApi',
  baseQuery: baseQueryWithRetry,
  tagTypes: ['Counts', 'Reports', 'Settings', 'ProjectDict', 'SubscriptionIssues', 'SubscriptionConfig', 'GitlabMilestones', 'UpdateProgress', 'Timesheet'],
  endpoints: (builder) => ({
    getCounts: builder.query<DateType, string>({
      query: (year) => `counts/${year}`,
      transformResponse: unwrap<DateType>('Не удалось загрузить производственный календарь'),
      providesTags: ['Counts'],
    }),
    getReports: builder.query<ReportType[], void>({
      query: () => 'reports',
      transformResponse: unwrap<ReportType[]>('Не удалось загрузить задачи из GitLab'),
      providesTags: ['Reports'],
    }),
    addOffDays: builder.mutation<DateType, { year: string; dates: string[] }>({
      query: ({ year, dates }) => ({
        url: `counts/${year}/off-days`,
        method: 'POST',
        body: { dates },
      }),
      transformResponse: unwrap<DateType>('Не удалось добавить отгулы'),
      invalidatesTags: ['Counts'],
    }),
    removeOffDay: builder.mutation<DateType, { year: string; date: string }>({
      query: ({ year, date }) => ({
        url: `counts/${year}/off-days/${date}`,
        method: 'DELETE',
      }),
      transformResponse: unwrap<DateType>('Не удалось удалить отгул'),
      invalidatesTags: ['Counts'],
    }),
    importDayOffs: builder.mutation<DateType, string>({
      query: (year) => ({
        url: `counts/${year}/import-day-offs`,
        method: 'POST',
      }),
      transformResponse: unwrap<DateType>('Не удалось импортировать данные'),
      invalidatesTags: ['Counts'],
    }),
    // Sends the year's dates to bridge, which merges them into its own; nothing changes locally, so no tag is invalidated.
    sendDayOffs: builder.mutation<DayOffsSendResultType, string>({
      query: (year) => ({
        url: `counts/${year}/send-day-offs`,
        method: 'POST',
      }),
      transformResponse: unwrap<DayOffsSendResultType>('Не удалось отправить данные'),
    }),
    pushReportToBridge: builder.mutation<unknown, PushReportPayload>({
      query: (payload) => ({
        url: 'reports/push-to-bridge',
        method: 'POST',
        body: payload,
      }),
      transformResponse: unwrap<unknown>('Не удалось отправить отчёт'),
    }),
    getSettings: builder.query<SettingsType, void>({
      query: () => 'settings',
      transformResponse: unwrap<SettingsType>('Не удалось загрузить настройки'),
      providesTags: ['Settings'],
    }),
    setSettings: builder.mutation<SettingsType, SettingsType>({
      query: (settings) => ({
        url: 'settings',
        method: 'POST',
        body: settings,
      }),
      transformResponse: unwrap<SettingsType>('Не удалось сохранить настройки'),
      invalidatesTags: ['Settings'],
    }),
    // Probes one integration with the form's (possibly unsaved) values; saves nothing.
    checkConnection: builder.mutation<ConnectionCheckResultType, { target: ConnectionCheckTarget; settings: SettingsType }>({
      query: ({ target, settings }) => ({
        url: `settings/check/${target}`,
        method: 'POST',
        body: { settings },
      }),
      transformResponse: unwrap<ConnectionCheckResultType>('Не удалось проверить соединение'),
    }),
    exportSettingsBundle: builder.query<SettingsBundleType, void>({
      query: () => 'settings/export',
      transformResponse: unwrap<SettingsBundleType>('Не удалось экспортировать настройки'),
    }),
    importSettingsBundle: builder.mutation<{ skippedYears: string[] }, SettingsBundleType>({
      query: (bundle) => ({
        url: 'settings/import',
        method: 'POST',
        body: bundle,
      }),
      transformResponse: unwrap<{ skippedYears: string[] }>('Не удалось импортировать настройки'),
      invalidatesTags: ['Settings', 'ProjectDict', 'SubscriptionConfig', 'Counts'],
    }),
    pushSettingsToBridge: builder.mutation<{ updatedAt: string }, { passphrase: string }>({
      query: (body) => ({
        url: 'settings/bridge-sync/push',
        method: 'POST',
        body,
      }),
      transformResponse: unwrap<{ updatedAt: string }>('Не удалось отправить настройки в bridge'),
    }),
    pullSettingsFromBridge: builder.mutation<
      { skippedYears: string[]; warning?: string },
      { bridgeApiUrl?: string; bridgeApiKey?: string; passphrase?: string }
    >({
      query: (body) => ({
        url: 'settings/bridge-sync/pull',
        method: 'POST',
        body,
      }),
      transformResponse: unwrap<{ skippedYears: string[]; warning?: string }>('Не удалось импортировать настройки из bridge'),
      invalidatesTags: ['Settings', 'ProjectDict', 'SubscriptionConfig', 'Counts'],
    }),
    getProjectDict: builder.query<ProjectDictType, void>({
      query: () => 'project-dict',
      transformResponse: unwrap<ProjectDictType>('Не удалось загрузить коды проектов'),
      providesTags: ['ProjectDict'],
    }),
    addProjectCode: builder.mutation<ProjectDictType, { code: string; label: string }>({
      query: (body) => ({
        url: 'project-dict',
        method: 'POST',
        body,
      }),
      transformResponse: unwrap<ProjectDictType>('Не удалось добавить код проекта'),
      invalidatesTags: ['ProjectDict'],
    }),
    removeProjectCode: builder.mutation<ProjectDictType, { code: string }>({
      query: ({ code }) => ({
        url: `project-dict/${code}`,
        method: 'DELETE',
      }),
      transformResponse: unwrap<ProjectDictType>('Не удалось удалить код проекта'),
      invalidatesTags: ['ProjectDict'],
    }),
    getSubscriptionIssues: builder.query<SubscriptionIssueType[], void>({
      query: () => 'subscription/issues',
      transformResponse: unwrap<SubscriptionIssueType[]>('Не удалось загрузить список задач'),
      providesTags: ['SubscriptionIssues'],
    }),
    startAnalysis: builder.mutation<{ iid: string; state: SubscriptionStateEntryType }, StartAnalysisPayload>({
      query: (payload) => ({ url: 'subscription/analysis', method: 'POST', body: payload }),
      transformResponse: unwrap<{ iid: string; state: SubscriptionStateEntryType }>('Не удалось запустить анализ'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    getAnalysisModules: builder.query<AnalysisModulesType, string>({
      query: (projectId) => `subscription/analysis/modules/${projectId}`,
      transformResponse: unwrap<AnalysisModulesType>('Не удалось загрузить список модулей'),
    }),
    // Re-read on every open: the backlog lives on a git branch and the
    // duplicate marks depend on GitHub's current issue list.
    getBacklog: builder.query<BacklogType, { projectId: number; iid: string }>({
      query: ({ projectId, iid }) => `subscription/analysis/${projectId}/${iid}/backlog`,
      transformResponse: unwrap<BacklogType>('Не удалось загрузить бэклог'),
      keepUnusedDataFor: 0,
    }),
    createBacklogIssues: builder.mutation<CreateBacklogIssuesResult, { projectId: number; iid: string; payload: CreateBacklogIssuesPayload }>({
      query: ({ projectId, iid, payload }) => ({ url: `subscription/analysis/${projectId}/${iid}/issues`, method: 'POST', body: payload }),
      transformResponse: unwrap<CreateBacklogIssuesResult>('Не удалось создать задачи'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    // Whether the server process is older than the code on disk (see the
    // server's utils/stale-code.ts) — polled, since staleness appears the moment
    // someone pulls a branch, not on any request of ours.
    getServerCodeStatus: builder.query<ServerCodeStatus, void>({
      query: () => 'version',
      transformResponse: unwrap<ServerCodeStatus>('Не удалось проверить версию сервера'),
    }),
    // Whether bridge has a newer build of reports than the one running (the server remembers the answer for half an hour;
    // `refresh` asks bridge again).
    getUpdateStatus: builder.query<UpdateStatusType, { refresh?: boolean } | void>({
      query: (arg) => ({ url: 'update/status', params: arg && arg.refresh ? { refresh: '1' } : undefined }),
      transformResponse: unwrap<UpdateStatusType>('Не удалось проверить обновления'),
    }),
    // Where a running (or the last) update stands; polled while one runs.
    getUpdateProgress: builder.query<UpdateProgressType | null, void>({
      query: () => 'update/progress',
      transformResponse: unwrap<UpdateProgressType | null>('Не удалось получить ход обновления'),
      providesTags: ['UpdateProgress'],
    }),
    // «Stop and start again»: stops a running or hung update and undoes what it changed; the next update is started by the caller.
    forceStopUpdate: builder.mutation<UpdateForceResultType, void>({
      query: () => ({ url: 'update/force', method: 'POST', body: {} }),
      transformResponse: unwrap<UpdateForceResultType>('Не удалось остановить обновление'),
      invalidatesTags: ['UpdateProgress'],
    }),
    // «Back to the previous version»: restores the files the last update changed from its backup; answers as soon as the applier runs.
    rollbackUpdate: builder.mutation<{ toVersion: string | null }, void>({
      query: () => ({ url: 'update/rollback', method: 'POST', body: {} }),
      transformResponse: unwrap<{ toVersion: string | null }>('Не удалось вернуться на прошлую версию'),
      invalidatesTags: ['UpdateProgress'],
    }),
    // Downloads, checks and starts the update of this install; answers as soon as the update process is running.
    applyUpdate: builder.mutation<{ releaseId: string }, void>({
      query: () => ({ url: 'update/apply', method: 'POST', body: {} }),
      transformResponse: unwrap<{ releaseId: string }>('Не удалось начать обновление'),
    }),
    setAutoStartWorkerModel: builder.mutation<SubscriptionConfigType, { model: WorkerModelType | null }>({
      query: (body) => ({ url: 'subscription/config/auto-start-worker', method: 'PUT', body }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось сохранить настройку'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    // What a push does when the leak check finds something: stop for keys (default), stop for anything, or only warn.
    setLeakScanMode: builder.mutation<SubscriptionConfigType, { mode: LeakScanModeType }>({
      query: (body) => ({ url: 'subscription/config/leak-scan-mode', method: 'PUT', body }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось сохранить настройку'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    getSubscriptionIssueTime: builder.query<{ humanTimeEstimate: string | null }, { projectId: number; iid: string }>({
      query: ({ projectId, iid }) => `subscription/issues/${projectId}/${iid}/time`,
      transformResponse: unwrap<{ humanTimeEstimate: string | null }>('Не удалось получить текущую оценку времени'),
    }),
    initSubscriptionIssue: builder.mutation<SubscriptionStateEntryType, { projectId: number; iid: string }>({
      query: ({ projectId, iid }) => ({ url: `subscription/issues/${projectId}/${iid}/init`, method: 'POST' }),
      transformResponse: unwrap<SubscriptionStateEntryType>('Не удалось создать ветку'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    getSubscriptionDraft: builder.query<SubscriptionDraftType, { projectId: number; iid: string }>({
      query: ({ projectId, iid }) => `subscription/issues/${projectId}/${iid}/draft`,
      transformResponse: unwrap<SubscriptionDraftType>('Не удалось подготовить предпросмотр'),
    }),
    pushSubscriptionIssue: builder.mutation<SubscriptionStateEntryType, { projectId: number; iid: string; payload: SubscriptionPushPayload }>({
      query: ({ projectId, iid, payload }) => ({
        url: `subscription/issues/${projectId}/${iid}/push`,
        method: 'POST',
        body: payload,
      }),
      transformResponse: unwrap<SubscriptionStateEntryType>('Не удалось отправить посылку в bridge'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    createManualSubscriptionIssue: builder.mutation<SubscriptionStateEntryType, CreateManualSubscriptionIssuePayload>({
      query: (payload) => ({ url: 'subscription/issues/manual', method: 'POST', body: payload }),
      transformResponse: unwrap<SubscriptionStateEntryType>('Не удалось создать посылку'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    removeSubscriptionIssue: builder.mutation<{ removed: boolean }, { projectId: number; iid: string }>({
      query: ({ projectId, iid }) => ({ url: `subscription/issues/${projectId}/${iid}`, method: 'DELETE' }),
      transformResponse: unwrap<{ removed: boolean }>('Не удалось удалить запись'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    pullSubscriptionIssue: builder.mutation<SubscriptionStateEntryType, { projectId: number; iid: string }>({
      query: ({ projectId, iid }) => ({ url: `subscription/issues/${projectId}/${iid}/pull`, method: 'POST' }),
      transformResponse: unwrap<SubscriptionStateEntryType>('Не удалось получить посылку из bridge'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    resetSubscriptionIssue: builder.mutation<
      { state: SubscriptionStateEntryType; stashed: boolean },
      { projectId: number; iid: string; discardFiles: boolean }
    >({
      query: ({ projectId, iid, discardFiles }) => ({ url: `subscription/issues/${projectId}/${iid}/reset`, method: 'POST', body: { discardFiles } }),
      transformResponse: unwrap<{ state: SubscriptionStateEntryType; stashed: boolean }>('Не удалось сбросить прогресс'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    publishSubscriptionIssue: builder.mutation<SubscriptionStateEntryType, { projectId: number; iid: string; payload: SubscriptionPublishPayload }>({
      query: ({ projectId, iid, payload }) => ({
        url: `subscription/issues/${projectId}/${iid}/publish`,
        method: 'POST',
        body: payload,
      }),
      transformResponse: unwrap<SubscriptionStateEntryType>('Не удалось опубликовать результат'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    getSubscriptionConfig: builder.query<SubscriptionConfigType, void>({
      query: () => 'subscription/config',
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось загрузить настройки подписки'),
      providesTags: ['SubscriptionConfig'],
    }),
    addTrackedProject: builder.mutation<SubscriptionConfigType, TrackedProjectType>({
      query: (project) => ({ url: 'subscription/config/tracked-projects', method: 'POST', body: project }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось добавить репозиторий'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    // A project that is moving to another repository: the current one is read, the target one gets the result.
    addMigration: builder.mutation<MigrationProjectType, Omit<MigrationProjectType, 'id'>>({
      query: (migration) => ({ url: 'subscription/config/migrations', method: 'POST', body: migration }),
      transformResponse: unwrap<MigrationProjectType>('Не удалось добавить миграцию'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    removeMigration: builder.mutation<SubscriptionConfigType, { id: string }>({
      query: ({ id }) => ({ url: `subscription/config/migrations/${id}`, method: 'DELETE' }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось удалить миграцию'),
      invalidatesTags: ['SubscriptionConfig', 'SubscriptionIssues'],
    }),
    createMigrationTask: builder.mutation<SubscriptionStateEntryType, CreateMigrationTaskPayload>({
      query: (payload) => ({ url: 'subscription/migration/tasks', method: 'POST', body: payload }),
      transformResponse: unwrap<SubscriptionStateEntryType>('Не удалось создать задачу миграции'),
      invalidatesTags: ['SubscriptionIssues'],
    }),
    removeTrackedProject: builder.mutation<SubscriptionConfigType, { gitlabProjectId: string }>({
      query: ({ gitlabProjectId }) => ({ url: `subscription/config/tracked-projects/${gitlabProjectId}`, method: 'DELETE' }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось удалить репозиторий'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    addDictionaryEntry: builder.mutation<SubscriptionConfigType, DictionaryEntryType>({
      query: (entry) => ({ url: 'subscription/config/dictionary', method: 'POST', body: entry }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось добавить запись словаря'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    removeDictionaryEntry: builder.mutation<SubscriptionConfigType, { key: string }>({
      query: ({ key }) => ({ url: `subscription/config/dictionary/${encodeURIComponent(key)}`, method: 'DELETE' }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось удалить запись словаря'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    updateDictionaryEntry: builder.mutation<SubscriptionConfigType, { oldKey: string; entry: DictionaryEntryType }>({
      query: ({ oldKey, entry }) => ({
        url: `subscription/config/dictionary/${encodeURIComponent(oldKey)}`,
        method: 'PUT',
        body: entry,
      }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось сохранить запись словаря'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    importDictionaryEntries: builder.mutation<SubscriptionConfigType, { entries: DictionaryEntryType[] }>({
      query: (body) => ({ url: 'subscription/config/dictionary/import', method: 'POST', body }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось импортировать словарь'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    addCommentTemplate: builder.mutation<SubscriptionConfigType, CommentTemplateType>({
      query: (template) => ({ url: 'subscription/config/comment-templates', method: 'POST', body: template }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось добавить шаблон'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    removeCommentTemplate: builder.mutation<SubscriptionConfigType, { id: string }>({
      query: ({ id }) => ({ url: `subscription/config/comment-templates/${id}`, method: 'DELETE' }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось удалить шаблон'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    setEncryptionSettings: builder.mutation<SubscriptionConfigType, EncryptionSettingsType>({
      query: (encryption) => ({ url: 'subscription/config/encryption', method: 'PUT', body: encryption }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось сохранить настройки шифрования'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    generateEncryptionKeyPair: builder.mutation<SubscriptionConfigType, void>({
      query: () => ({ url: 'subscription/config/encryption/generate', method: 'POST' }),
      transformResponse: unwrap<SubscriptionConfigType>('Не удалось сгенерировать пару ключей'),
      invalidatesTags: ['SubscriptionConfig'],
    }),
    applyPurge: builder.mutation<PurgeApplyResultType, PurgeApplyPayload>({
      query: (payload) => ({ url: 'subscription/purge/apply', method: 'POST', body: payload }),
      transformResponse: unwrap<PurgeApplyResultType>('Не удалось применить словарь'),
    }),
    // The groups the token's user belongs to; re-read when the GitLab URL/token change (the 'Settings' tag).
    // What GitLab says was logged day by day, against the norm of the production calendar.
    getUndertime: builder.query<UndertimeType, { year: string; month: string }>({
      query: ({ year, month }) => `timesheet/undertime?year=${year}&month=${month}`,
      transformResponse: unwrap<UndertimeType>('Не удалось получить списанное время из GitLab'),
      providesTags: ['Timesheet'],
    }),
    // What was actually logged in the month, entry by entry — read when the person asks for the file, never kept.
    getMonthLog: builder.query<TimesheetMonthLogType, { year: string; month: string }>({
      query: ({ year, month }) => `timesheet/log?year=${year}&month=${month}`,
      transformResponse: unwrap<TimesheetMonthLogType>('Не удалось получить списанное время за месяц'),
      keepUnusedDataFor: 0,
    }),
    // A suggestion for one day made from GitLab's events; nothing is written by asking for it, and it is never kept: a day's events move.
    getTimesheetDraft: builder.query<TimesheetDraftType, { date: string }>({
      query: ({ date }) => `timesheet/draft?date=${date}`,
      transformResponse: unwrap<TimesheetDraftType>('Не удалось собрать черновик списания'),
      keepUnusedDataFor: 0,
    }),
    // A suggestion for every short past day of a month at once; like the day's, it writes nothing and is never kept.
    getMonthDrafts: builder.query<TimesheetMonthDraftType, { year: string; month: string }>({
      query: ({ year, month }) => `timesheet/draft/month?year=${year}&month=${month}`,
      transformResponse: unwrap<TimesheetMonthDraftType>('Не удалось собрать черновики за месяц'),
      keepUnusedDataFor: 0,
    }),
    // What the person confirmed for several days; the answer is per day, per entry.
    applyMonthDrafts: builder.mutation<TimesheetMonthApplyResultType, { days: { date: string; entries: TimesheetApplyEntryType[] }[] }>({
      query: (body) => ({ url: 'timesheet/draft/month/apply', method: 'POST', body }),
      transformResponse: unwrap<TimesheetMonthApplyResultType>('Не удалось списать время за месяц'),
      invalidatesTags: ['Timesheet'],
    }),
    // The only call that writes to GitLab: what the person confirmed, entry by entry. The undertime card is read again afterwards.
    applyTimesheetDraft: builder.mutation<TimesheetApplyResultType, { date: string; entries: TimesheetApplyEntryType[] }>({
      query: (body) => ({ url: 'timesheet/draft/apply', method: 'POST', body }),
      transformResponse: unwrap<TimesheetApplyResultType>('Не удалось списать время'),
      invalidatesTags: ['Timesheet'],
    }),
    // Takes back what the draft logged a moment ago (the entries it was given the ids of); reports remembers them for a day.
    undoTimesheetDraft: builder.mutation<TimesheetUndoResultType, { ids: string[] }>({
      query: (body) => ({ url: 'timesheet/draft/undo', method: 'POST', body }),
      transformResponse: unwrap<TimesheetUndoResultType>('Не удалось отменить списание'),
      invalidatesTags: ['Timesheet'],
    }),
    getGitlabGroups: builder.query<GitlabGroupType[], void>({
      query: () => 'gitlab/groups',
      transformResponse: unwrap<GitlabGroupType[]>('Не удалось загрузить группы GitLab'),
      providesTags: ['Settings'],
    }),
    getGitlabMilestones: builder.query<GitlabMilestoneType[], string>({
      query: (groupId) => `gitlab/groups/${groupId}/milestones`,
      transformResponse: unwrap<GitlabMilestoneType[]>('Не удалось загрузить milestones'),
      providesTags: ['GitlabMilestones'],
    }),
    createGitlabMilestone: builder.mutation<GitlabMilestoneType, { groupId: string; milestone: MilestoneInputType }>({
      query: ({ groupId, milestone }) => ({ url: `gitlab/groups/${groupId}/milestones`, method: 'POST', body: milestone }),
      transformResponse: unwrap<GitlabMilestoneType>('Не удалось создать milestone'),
      invalidatesTags: ['GitlabMilestones'],
    }),
    updateGitlabMilestone: builder.mutation<GitlabMilestoneType, { groupId: string; milestoneId: number; changes: MilestoneUpdateType }>({
      query: ({ groupId, milestoneId, changes }) => ({ url: `gitlab/groups/${groupId}/milestones/${milestoneId}`, method: 'PUT', body: changes }),
      transformResponse: unwrap<GitlabMilestoneType>('Не удалось сохранить milestone'),
      invalidatesTags: ['GitlabMilestones'],
    }),
    addYearMilestones: builder.mutation<YearMilestonesResultType, { groupId: string; year: string }>({
      query: ({ groupId, year }) => ({ url: `gitlab/groups/${groupId}/milestones/year`, method: 'POST', body: { year } }),
      transformResponse: unwrap<YearMilestonesResultType>('Не удалось добавить milestones'),
      // Even a partly failed run created some: the list is read again either way.
      invalidatesTags: ['GitlabMilestones'],
    }),
  }),
});

export const {
  useGetUndertimeQuery,
  useGetTimesheetDraftQuery,
  useGetMonthDraftsQuery,
  useLazyGetMonthLogQuery,
  useApplyMonthDraftsMutation,
  useApplyTimesheetDraftMutation,
  useUndoTimesheetDraftMutation,
  useRollbackUpdateMutation,
  useForceStopUpdateMutation,
  useGetGitlabGroupsQuery,
  useGetGitlabMilestonesQuery,
  useCreateGitlabMilestoneMutation,
  useUpdateGitlabMilestoneMutation,
  useAddYearMilestonesMutation,
  useGetCountsQuery,
  useGetReportsQuery,
  useAddOffDaysMutation,
  useRemoveOffDayMutation,
  useImportDayOffsMutation,
  useSendDayOffsMutation,
  usePushReportToBridgeMutation,
  useGetSettingsQuery,
  useSetSettingsMutation,
  useCheckConnectionMutation,
  useLazyExportSettingsBundleQuery,
  useImportSettingsBundleMutation,
  usePushSettingsToBridgeMutation,
  usePullSettingsFromBridgeMutation,
  useGetProjectDictQuery,
  useAddProjectCodeMutation,
  useRemoveProjectCodeMutation,
  useGetSubscriptionIssuesQuery,
  useStartAnalysisMutation,
  useGetAnalysisModulesQuery,
  useGetBacklogQuery,
  useCreateBacklogIssuesMutation,
  useGetServerCodeStatusQuery,
  useGetUpdateStatusQuery,
  useLazyGetUpdateStatusQuery,
  useGetUpdateProgressQuery,
  useApplyUpdateMutation,
  useSetAutoStartWorkerModelMutation,
  useSetLeakScanModeMutation,
  useGetSubscriptionIssueTimeQuery,
  useInitSubscriptionIssueMutation,
  useLazyGetSubscriptionDraftQuery,
  usePushSubscriptionIssueMutation,
  useCreateManualSubscriptionIssueMutation,
  useRemoveSubscriptionIssueMutation,
  usePullSubscriptionIssueMutation,
  useResetSubscriptionIssueMutation,
  usePublishSubscriptionIssueMutation,
  useGetSubscriptionConfigQuery,
  useAddTrackedProjectMutation,
  useRemoveTrackedProjectMutation,
  useAddMigrationMutation,
  useRemoveMigrationMutation,
  useCreateMigrationTaskMutation,
  useAddDictionaryEntryMutation,
  useRemoveDictionaryEntryMutation,
  useUpdateDictionaryEntryMutation,
  useImportDictionaryEntriesMutation,
  useAddCommentTemplateMutation,
  useRemoveCommentTemplateMutation,
  useSetEncryptionSettingsMutation,
  useGenerateEncryptionKeyPairMutation,
  useApplyPurgeMutation,
} = reportsApi;
export default reportsApi;
