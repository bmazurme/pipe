import { useEffect, useMemo, useRef, useState } from 'react';
import { FaceRobot, LockOpen } from '@gravity-ui/icons';
import { Alert, Button, Card, Checkbox, Icon, Select, Switch, Text, TextArea } from '@gravity-ui/uikit';
import { Link, useSearchParams } from 'react-router-dom';

import {
  ClaudeCredential,
  StoredFileMeta,
  WorkerJobModel,
  useCreateJobMutation,
  useListClaudeCredentialsQuery,
  useGetJobHistoryPreviewQuery,
  useListContextsQuery,
  useListFilesQuery,
  useListProviderCredentialsQuery,
  useListWorkersQuery,
  usePeekFileMutation,
} from '../../store/api';
import { decryptParcel, isEncryptedFile, publicKeyFromPrivate, stripEncryptedSuffix } from '../../shared/lib/parcelCrypto';
import { useParcelKeys } from '../../shared/lib/parcelKeys';
import { useAppSelector } from '../../store/hooks';
import { ParcelKeyPicker } from '../../widgets/ParcelKeyPicker';
import { SectionHeader } from '../../widgets/SectionHeader';
import { uploadWithProgress } from '../StoragePage/uploadWithProgress';
import styles from './WorkerPage.module.css';
import { MODEL_OPTIONS, WORKER_STATUS_POLL_INTERVAL_MS } from './constants';
import { fiveHourResetAt } from './claudeLimits';
import { describeAvailability, modelName, pinnableWorkers, WORKER_STATE_LABEL } from './fleet';
import { FallbackModelsSelect } from './FallbackModelsSelect';
import { ReviewModelSelect } from './ReviewModelSelect';

const LAST_MODEL_KEY = 'worker.lastModel';
const NO_CONTEXT = 'none';
const ANY_WORKER = 'any';
const START_NOW = 'now';
const START_1H = '1h';
const START_3H = '3h';
const START_RESET = 'reset';
const WORKER_TIMEOUT = 'worker';

// How many times the work may be redone after the reviewer's remarks.
const REVIEW_ROUNDS_OPTIONS = [
  { value: '0', content: 'Только проверить, не переделывать' },
  { value: '1', content: 'Переделать до 1 раза' },
  { value: '2', content: 'Переделать до 2 раз' },
  { value: '3', content: 'Переделать до 3 раз' },
];

// The run's time limit: the worker's own setting unless the owner gives this job more.
const TIMEOUT_OPTIONS = [
  { value: WORKER_TIMEOUT, content: 'Как у worker\'а' },
  { value: '3600', content: '1 ч' },
  { value: '7200', content: '2 ч' },
  { value: '14400', content: '4 ч' },
];

const PROVIDER_MODELS: WorkerJobModel[] = ['deepseek', 'qwen', 'custom'];

// A per-viewer convenience only — storage can be blocked or throw, and the
// form must work identically without it.
function readLastModel(): WorkerJobModel | undefined {
  try {
    const value = localStorage.getItem(LAST_MODEL_KEY);

    return MODEL_OPTIONS.some((option) => option.value === value) ? (value as WorkerJobModel) : undefined;
  } catch {
    return undefined;
  }
}

function rememberModel(model: WorkerJobModel): void {
  try {
    localStorage.setItem(LAST_MODEL_KEY, model);
  } catch {
    // Not remembering the choice is fine.
  }
}

// "custom:<key id>" is how Improve and Lab name a model of the owner's own server; a Worker job says it as the model `custom`
// plus the key.
function reviewPayload(
  choice: string | null,
  maxRounds: number,
): { reviewModel?: WorkerJobModel; reviewProviderCredentialId?: number; reviewMaxRounds?: number } {
  if (!choice) return {};
  const custom = /^custom:(\d+)$/.exec(choice);

  return custom
    ? { reviewModel: 'custom', reviewProviderCredentialId: Number(custom[1]), reviewMaxRounds: maxRounds }
    : { reviewModel: choice as WorkerJobModel, reviewMaxRounds: maxRounds };
}

interface NewJobFormProps {
  onCreated: (jobId: number) => void;
  /** Take the owner to the Worker'ы tab (there is nobody to run the job yet). */
  onOpenWorkers?: () => void;
}

export function NewJobForm({ onCreated, onOpenWorkers }: NewJobFormProps) {
  const { data: filesData, isLoading: isLoadingFiles, isError: isFilesError, refetch: refetchFiles } = useListFilesQuery();
  const { data: claudeCredentialsData } = useListClaudeCredentialsQuery();
  const { data: contextsData } = useListContextsQuery();
  const { data: workers } = useListWorkersQuery(undefined, {
    pollingInterval: WORKER_STATUS_POLL_INTERVAL_MS,
    skipPollingIfUnfocused: true,
  });
  const { data: providerCredentialsData } = useListProviderCredentialsQuery();
  const [createJob, { isLoading: isCreating }] = useCreateJobMutation();
  const [peekFile] = usePeekFileMutation();
  const accessToken = useAppSelector((state) => state.auth.accessToken);

  const files = filesData ?? [];

  const [sourceFileId, setSourceFileId] = useState<number | undefined>(undefined);
  // `?sourceFileId=` (the Storage "На воркер" link) is read once on mount and applied as soon as
  // the parcel list has loaded, then dropped so a reload does not pin the selection.
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedSourceFileId = useRef(searchParams.get('sourceFileId'));

  useEffect(() => {
    const requested = requestedSourceFileId.current;

    if (requested === null || !filesData) return;
    requestedSourceFileId.current = null;
    if (filesData.some((file) => String(file.id) === requested)) {
      setSourceFileId(Number(requested));
    }
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);

        next.delete('sourceFileId');

        return next;
      },
      { replace: true },
    );
  }, [filesData, setSearchParams]);

  const [model, setModel] = useState<WorkerJobModel | undefined>(readLastModel);
  const [claudeCredentialId, setClaudeCredentialId] = useState<number | undefined>(undefined);
  // gpt/deepseek/qwen: which stored API key; undefined = the account's first one for that provider.
  const [providerCredentialId, setProviderCredentialId] = useState<number | undefined>(undefined);
  // undefined = any free worker (the default); a number pins the job to that worker.
  const [targetWorkerId, setTargetWorkerId] = useState<number | undefined>(undefined);
  // Deliberately never defaulted or remembered: a job runs without a context unless the
  // owner attaches one for this launch.
  const [contextId, setContextId] = useState<number | undefined>(undefined);
  const [startWhen, setStartWhen] = useState(START_NOW);
  // undefined = the worker's own job timeout (the default, nothing is sent).
  const [timeoutSec, setTimeoutSec] = useState<number | undefined>(undefined);
  // null = no check (the default, nothing is sent): "custom:<key id>" for a model of the owner's own server, else a model's name.
  const [reviewChoice, setReviewChoice] = useState<string | null>(null);
  const [fallbackModels, setFallbackModels] = useState<string[]>([]);
  const [reviewRounds, setReviewRounds] = useState(1);
  const [includeHistory, setIncludeHistory] = useState(false);
  const [notifyOnFinish, setNotifyOnFinish] = useState(false);
  const [decryptKey, setDecryptKey] = useState('');
  // For an encrypted parcel the result goes back encrypted too, with the public half of the same key (on by default).
  const [encryptResult, setEncryptResult] = useState(true);
  const { keys: parcelKeys } = useParcelKeys();
  const [createError, setCreateError] = useState<string | null>(null);
  // Separate from isCreating (the createJob mutation itself): this covers
  // the decrypt-and-re-upload round trip that has to finish first for an
  // encrypted source, which createJob's own loading state knows nothing about.
  const [isPreparingSource, setIsPreparingSource] = useState(false);

  // Only asked once a parcel is chosen: it is about that parcel's task.
  const { data: historyPreview } = useGetJobHistoryPreviewQuery(sourceFileId ?? 0, { skip: !sourceFileId });
  const earlierRuns = historyPreview?.count ?? 0;

  const isClaudeModel = model === 'sonnet' || model === 'opus' || model === 'haiku';
  const isProviderModel = model !== undefined && PROVIDER_MODELS.includes(model);
  // Any other server is chosen only by its key: there is no "the first one" to fall back on.
  const isCustomModel = model === 'custom';
  const providerKeys = useMemo(
    () => (providerCredentialsData ?? []).filter((credential) => credential.provider === model),
    [providerCredentialsData, model],
  );
  const pinChoices = useMemo(() => pinnableWorkers(workers ?? [], model), [workers, model]);
  const availability = workers ? describeAvailability(workers, model, targetWorkerId) : null;

  // Another model may be one the pinned worker cannot run (or the worker was deleted): back to "any free worker".
  useEffect(() => {
    if (targetWorkerId !== undefined && !pinChoices.some((worker) => worker.id === targetWorkerId)) {
      setTargetWorkerId(undefined);
    }
  }, [pinChoices, targetWorkerId]);

  // A key of another provider does not apply to this model.
  useEffect(() => {
    if (providerCredentialId !== undefined && !providerKeys.some((credential) => credential.id === providerCredentialId)) {
      setProviderCredentialId(undefined);
    }
  }, [providerKeys, providerCredentialId]);

  // Defaults to the first (oldest-added) credential the moment the list
  // loads — only while nothing has been explicitly picked yet, so a
  // deliberate choice is never silently overwritten by a later refetch.
  useEffect(() => {
    if (claudeCredentialId === undefined && claudeCredentialsData && claudeCredentialsData.length > 0) {
      setClaudeCredentialId(claudeCredentialsData[0].id);
    }
  }, [claudeCredentialId, claudeCredentialsData]);

  // A custom model runs on the server of its key: preselect the first one, then it is the owner's pick.
  useEffect(() => {
    if (isCustomModel && providerCredentialId === undefined && providerKeys.length > 0) {
      setProviderCredentialId(providerKeys[0].id);
    }
  }, [isCustomModel, providerCredentialId, providerKeys]);

  // The check is made by another model: the one that does the work is not offered, and a choice it now equals is dropped.
  const executorModel = model === 'custom' ? (providerCredentialId !== undefined ? `custom:${providerCredentialId}` : null) : (model ?? null);

  useEffect(() => {
    if (reviewChoice !== null && reviewChoice === executorModel) setReviewChoice(null);
  }, [reviewChoice, executorModel]);

  // The same for the spare models: the one the work now runs on is dropped from the list.
  useEffect(() => {
    if (executorModel !== null && fallbackModels.includes(executorModel)) setFallbackModels((chosen) => chosen.filter((m) => m !== executorModel));
  }, [fallbackModels, executorModel]);

  const resetAt = isClaudeModel
    ? fiveHourResetAt(claudeCredentialsData?.find((credential) => credential.id === claudeCredentialId)?.limits, Date.now())
    : null;
  // The choice only stands while its option is offered (another token or model may have no upcoming reset).
  const effectiveStart = startWhen === START_RESET && !resetAt ? START_NOW : startWhen;
  const startOptions = [
    { value: START_NOW, content: 'Сейчас' },
    { value: START_1H, content: 'Через 1 час' },
    { value: START_3H, content: 'Через 3 часа' },
    ...(resetAt
      ? [
          {
            value: START_RESET,
            content: `После сброса лимита (${new Date(resetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`,
          },
        ]
      : []),
  ];

  const selectedFile = useMemo(
    () => filesData?.find((file: StoredFileMeta) => file.id === sourceFileId),
    [filesData, sourceFileId],
  );
  const needsDecryptKey = Boolean(selectedFile && isEncryptedFile(selectedFile.originalName));

  const handleCreate = async () => {
    if (!sourceFileId || !model || !selectedFile) return;
    if (needsDecryptKey && !decryptKey.trim()) return;

    setCreateError(null);

    try {
      // Worker only ever accepts unencrypted parcels (see
      // WorkerService.create on the backend) — an encrypted source gets
      // decrypted client-side first and re-uploaded as a plain Storage
      // file, which then becomes the job's actual source. The key itself
      // never leaves this tab.
      let actualSourceFileId = sourceFileId;
      let resultPublicKey: string | undefined;

      if (needsDecryptKey) {
        setIsPreparingSource(true);
        const encrypted = await peekFile(sourceFileId).unwrap();
        const decrypted = await decryptParcel(encrypted, decryptKey.trim());
        if (encryptResult) resultPublicKey = await publicKeyFromPrivate(decryptKey.trim());
        // Keeps the parcel's own task address: the worker's result inherits it, which is how reports / sync find it again.
        const uploaded = await uploadWithProgress(
          decrypted,
          stripEncryptedSuffix(selectedFile.originalName),
          accessToken,
          () => {},
          { channel: selectedFile.channel, taskKey: selectedFile.taskKey, direction: selectedFile.direction },
        );
        actualSourceFileId = uploaded.id;
        setIsPreparingSource(false);
      }

      const notBefore =
        effectiveStart === START_1H
          ? new Date(Date.now() + 3_600_000).toISOString()
          : effectiveStart === START_3H
            ? new Date(Date.now() + 3 * 3_600_000).toISOString()
            : effectiveStart === START_RESET
              ? (resetAt ?? undefined)
              : undefined;

      const job = await createJob({
        sourceFileId: actualSourceFileId,
        model,
        ...(isClaudeModel && claudeCredentialId ? { claudeCredentialId } : {}),
        ...(isProviderModel && providerCredentialId ? { providerCredentialId } : {}),
        ...(targetWorkerId ? { targetWorkerId } : {}),
        ...(contextId ? { contextId } : {}),
        ...(includeHistory ? { includeHistory: true } : {}),
        ...(notifyOnFinish ? { notifyOnFinish: true } : {}),
        ...(notBefore ? { notBefore } : {}),
        ...(timeoutSec ? { timeoutSec } : {}),
        ...(resultPublicKey ? { resultPublicKey } : {}),
        ...reviewPayload(reviewChoice, reviewRounds),
        ...(fallbackModels.length > 0 ? { fallbackModels: fallbackModels as WorkerJobModel[] } : {}),
      }).unwrap();
      rememberModel(model);
      setSourceFileId(undefined);
      setContextId(undefined);
      setIncludeHistory(false);
      setStartWhen(START_NOW);
      setTimeoutSec(undefined);
      setReviewChoice(null);
      setFallbackModels([]);
      setDecryptKey('');
      onCreated(job.id);
    } catch (err) {
      setIsPreparingSource(false);
      // createJob's own rejection is a plain string (its transformErrorResponse);
      // decryptParcel/uploadWithProgress throw real Error instances.
      if (typeof err === 'string') {
        setCreateError(err);
      } else {
        setCreateError(err instanceof Error ? err.message : 'Не удалось создать задачу');
      }
    }
  };

  const keyLabel = `API-ключ ${model ? modelName(model) : ''}`.trim();

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Новая задача" />

      {isFilesError && files.length === 0 ? (
        <Alert
          theme="danger"
          title="Не удалось загрузить список посылок"
          actions={
            <Button view="outlined" onClick={() => refetchFiles()}>
              Повторить
            </Button>
          }
        />
      ) : files.length === 0 && !isLoadingFiles ? (
        <Text color="secondary">В Storage нет посылок — загрузите файл на странице Storage.</Text>
      ) : (
        <>
          <div className={styles.createForm}>
            <Select
              label="Посылка"
              aria-label="Посылка"
              value={sourceFileId ? [String(sourceFileId)] : []}
              onUpdate={([value]) => {
                setSourceFileId(value ? Number(value) : undefined);
                setDecryptKey('');
              }}
              options={files.map((file: StoredFileMeta) => ({
                value: String(file.id),
                content: isEncryptedFile(file.originalName) ? `🔒 ${file.originalName}` : file.originalName,
              }))}
              width="max"
              loading={isLoadingFiles}
            />
            <Select
              label="Модель"
              aria-label="Модель"
              value={model ? [model] : []}
              onUpdate={([value]) => setModel(value as WorkerJobModel)}
              options={MODEL_OPTIONS}
              width="max"
            />
            {isClaudeModel && (
              <Select
                label="Claude-токен"
                aria-label="Claude-токен"
                value={claudeCredentialId ? [String(claudeCredentialId)] : []}
                onUpdate={([value]) => setClaudeCredentialId(value ? Number(value) : undefined)}
                options={(claudeCredentialsData ?? []).map((credential: ClaudeCredential) => ({
                  value: String(credential.id),
                  content: credential.name,
                }))}
                width="max"
              />
            )}
            {isProviderModel && providerKeys.length > 0 && (
              <Select
                label={keyLabel}
                aria-label={keyLabel}
                value={[providerCredentialId ? String(providerCredentialId) : 'default']}
                onUpdate={([value]) => setProviderCredentialId(value && value !== 'default' ? Number(value) : undefined)}
                options={[
                  ...(isCustomModel ? [] : [{ value: 'default', content: 'Ключ по умолчанию (первый)' }]),
                  ...providerKeys.map((credential) => ({
                    value: String(credential.id),
                    content: isCustomModel
                      ? `${credential.name}${credential.model ? ` · ${credential.model}` : ''}`
                      : `${credential.name} ${credential.keyHint}`,
                  })),
                ]}
                width="max"
              />
            )}
            <Select
              label="Worker"
              aria-label="Worker"
              value={[targetWorkerId ? String(targetWorkerId) : ANY_WORKER]}
              onUpdate={([value]) => setTargetWorkerId(value && value !== ANY_WORKER ? Number(value) : undefined)}
              options={[
                { value: ANY_WORKER, content: 'Любой свободный worker' },
                ...pinChoices.map((worker) => ({
                  value: String(worker.id),
                  content: `${worker.name} — ${WORKER_STATE_LABEL[worker.state].toLowerCase()}`,
                })),
              ]}
              width="max"
            />
            <Select
              label="Контекст"
              aria-label="Контекст"
              value={[contextId ? String(contextId) : NO_CONTEXT]}
              onUpdate={([value]) => setContextId(value && value !== NO_CONTEXT ? Number(value) : undefined)}
              options={[
                { value: NO_CONTEXT, content: 'Без контекста' },
                ...(contextsData ?? []).map((context) => ({ value: String(context.id), content: context.name })),
              ]}
              width="max"
            />
            <Select
              label="Когда запустить"
              aria-label="Когда запустить"
              value={[effectiveStart]}
              onUpdate={([value]) => setStartWhen(value ?? START_NOW)}
              options={startOptions}
              width="max"
            />
            <Select
              label="Лимит времени"
              aria-label="Лимит времени"
              value={[timeoutSec ? String(timeoutSec) : WORKER_TIMEOUT]}
              onUpdate={([value]) => setTimeoutSec(value && value !== WORKER_TIMEOUT ? Number(value) : undefined)}
              options={TIMEOUT_OPTIONS}
              width="max"
            />
            <ReviewModelSelect value={reviewChoice} onChange={setReviewChoice} executorModel={executorModel} />
            {reviewChoice && (
              <Select
                label="После проверки"
                aria-label="После проверки"
                value={[String(reviewRounds)]}
                onUpdate={([value]) => setReviewRounds(value ? Number(value) : 1)}
                options={REVIEW_ROUNDS_OPTIONS}
                width="max"
              />
            )}
            <FallbackModelsSelect value={fallbackModels} onChange={setFallbackModels} executorModel={executorModel} />
            <Button
              view="action"
              onClick={() => void handleCreate()}
              loading={isCreating || isPreparingSource}
              disabled={!sourceFileId || !model || (needsDecryptKey && !decryptKey.trim()) || (isCustomModel && providerCredentialId === undefined)}
            >
              <Icon data={FaceRobot} size={16} />
              Запустить
            </Button>
          </div>

          <Switch
            checked={includeHistory}
            onUpdate={setIncludeHistory}
            disabled={Boolean(sourceFileId) && earlierRuns === 0}
            content={
              sourceFileId
                ? earlierRuns > 0
                  ? `Подмешать итоги прошлых запусков (${earlierRuns})`
                  : 'Подмешать итоги прошлых запусков (по этой задаче их ещё нет)'
                : 'Подмешать итоги прошлых запусков'
            }
          />

          <Switch checked={notifyOnFinish} onUpdate={setNotifyOnFinish} content="Уведомить в Telegram, когда закончится" />

          {isProviderModel && providerCredentialsData && providerKeys.length === 0 && (
            <Alert
              theme="warning"
              view="outlined"
              message={
                isCustomModel ? (
                  <>
                    Нет ни одного ключа для своей модели — без него задачу не запустить. <Link to="?tab=keys">Добавить ключ</Link>
                  </>
                ) : (
                  <>
                    Для {model ? modelName(model) : 'этой модели'} нет сохранённого API-ключа — worker возьмёт ключ из своей среды, если он там
                    есть, иначе задача завершится ошибкой. <Link to="?tab=keys">Добавить ключ</Link>
                  </>
                )
              }
            />
          )}

          {availability && (
            <Alert
              theme={availability.tone}
              view="outlined"
              message={availability.text}
              actions={
                workers && workers.length === 0 && onOpenWorkers ? (
                  <Button size="s" view="action" onClick={onOpenWorkers}>
                    Добавить worker
                  </Button>
                ) : undefined
              }
            />
          )}

          <Text variant="caption-2" color="secondary">
            {contextId || includeHistory
              ? `К задаче будет прикреплено: ${[contextId ? 'копия выбранного контекста' : null, includeHistory ? 'итоги прошлых запусков' : null].filter(Boolean).join(' и ')}.`
              : 'Контекст не прикреплён.'}{' '}
            <Link to="/context">Управление контекстами</Link>
          </Text>

          {(!sourceFileId || !model) && (
            <Text variant="caption-2" color="secondary">
              {!sourceFileId && !model
                ? 'Выберите посылку и модель, чтобы запустить задачу.'
                : !sourceFileId
                  ? 'Выберите посылку.'
                  : 'Выберите модель.'}
            </Text>
          )}

          {needsDecryptKey && (
            <label className={styles.decryptField}>
              <Text variant="body-2" color="secondary">
                <Icon data={LockOpen} size={14} /> Эта посылка зашифрована — приватный ключ для расшифровки
                (используется только в браузере, на сервер не отправляется)
              </Text>
              <ParcelKeyPicker keys={parcelKeys} onPick={setDecryptKey} />
              <TextArea value={decryptKey} onUpdate={setDecryptKey} rows={2} placeholder="-----BEGIN PRIVATE KEY-----" />
            </label>
          )}

          {needsDecryptKey && (
            <Checkbox checked={encryptResult} onUpdate={setEncryptResult} size="m">
              Зашифровать результат для отправки обратно (публичной половиной этого ключа)
            </Checkbox>
          )}
        </>
      )}

      {createError && <Alert theme="danger" view="filled" message={createError} className={styles.createError} />}
    </Card>
  );
}
