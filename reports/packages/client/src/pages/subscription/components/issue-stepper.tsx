import { useState, type ClipboardEvent } from 'react';
import { Alert, Button, Checkbox, Dialog, DialogBody, DialogFooter, DialogHeader, Icon, Select, Text, TextInput, useToaster } from '@gravity-ui/uikit';
import { Check, CodeFork, ArrowUpFromLine, ArrowDownToLine, ArrowRotateLeft, PaperPlane } from '@gravity-ui/icons';
import type { SubscriptionDraftType, SubscriptionIssueType, SubscriptionStepType } from '@reports/shared';

import {
  useGetSubscriptionConfigQuery,
  useGetSubscriptionIssueTimeQuery,
  useInitSubscriptionIssueMutation,
  useLazyGetSubscriptionDraftQuery,
  usePushSubscriptionIssueMutation,
  usePullSubscriptionIssueMutation,
  usePublishSubscriptionIssueMutation,
  useResetSubscriptionIssueMutation,
} from '../../../store/api';
import { describeError } from '../../../utils/describe-error';
import { MAX_ATTACHMENTS, toAttachments, type Attachment } from './attachments';
import { leakBlockDetails } from './leak-block';
import { ScreenshotAttachments } from './screenshot-attachments';

import style from '../subscription.module.css';

const STEP_ORDER: SubscriptionStepType[] = ['init', 'pushed', 'pulled', 'published'];
const STEP_LABELS = ['Init', 'Push', 'Pull', 'Publish'];
const STEP_HINTS = ['Ветка', 'Отправка', 'Результат', 'GitLab'];

function IssueStepper({ issue }: { issue: SubscriptionIssueType }) {
  const toaster = useToaster();
  const [init, { isLoading: isIniting }] = useInitSubscriptionIssueMutation();
  const [getDraft, { isFetching: isLoadingDraft }] = useLazyGetSubscriptionDraftQuery();
  const [push, { isLoading: isPushing }] = usePushSubscriptionIssueMutation();
  const [pull, { isLoading: isPulling }] = usePullSubscriptionIssueMutation();
  const [publish, { isLoading: isPublishing }] = usePublishSubscriptionIssueMutation();
  const [reset, { isLoading: isResetting }] = useResetSubscriptionIssueMutation();
  // The confirmation of «Сбросить прогресс»; the files of the result go into git stash (not deleted) unless the person unticks it.
  const [isResetOpen, setIsResetOpen] = useState(false);
  const [discardFiles, setDiscardFiles] = useState(true);
  const { data: config } = useGetSubscriptionConfigQuery();

  // Set only while the review form is open — pre-filled from the draft
  // endpoint's anonymized preview, edited in place, then sent back verbatim
  // on confirm so what was reviewed is exactly what gets pushed.
  const [reviewDraft, setReviewDraft] = useState<SubscriptionDraftType | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // What the push was stopped for (the leak check), kept in the review panel instead of a toast that disappears. While it is set the
  // button says «Всё равно отправить»: pressing it again is the person's word that it is a false alarm. Anything edited afterwards
  // drops it, so the confirmation is only ever for what was actually looked at.
  const [leakBlock, setLeakBlock] = useState<string | null>(null);

  const currentIndex = issue.subscription ? STEP_ORDER.indexOf(issue.subscription.step) : -1;
  const nextIndex = currentIndex + 1;
  const isPublishStep = nextIndex === 3;

  const { data: timeData } = useGetSubscriptionIssueTimeQuery(
    { projectId: issue.projectId, iid: issue.iid },
    { skip: !isPublishStep },
  );

  const [templateId, setTemplateId] = useState<string | undefined>(undefined);
  const [timeEstimate, setTimeEstimate] = useState('');
  const [openMr, setOpenMr] = useState(false);
  const isGitlabTask = issue.source !== 'github' && !issue.subscription?.manual;

  const disabledReason = !issue.tracked
    ? 'Этот проект не отслеживается — добавьте локальный репозиторий в Settings'
    : undefined;

  const args = { projectId: issue.projectId, iid: issue.iid };

  const run = async (action: () => Promise<unknown>, successTitle: string, errorTitle: string) => {
    try {
      await action();
      toaster.add({ name: `subscription-${issue.iid}-ok`, theme: 'success', title: successTitle, autoHiding: 3000 });
    } catch (error) {
      toaster.add({
        name: `subscription-${issue.iid}-error`,
        theme: 'danger',
        title: errorTitle,
        content: describeError(error),
        isClosable: true,
      });
    }
  };

  const handleInit = () => run(() => init(args).unwrap(), 'Ветка создана', 'Не удалось создать ветку');

  const handleOpenReview = async () => {
    try {
      const draft = await getDraft(args).unwrap();
      setReviewDraft(draft);
    } catch (error) {
      toaster.add({
        name: `subscription-${issue.iid}-draft-error`,
        theme: 'danger',
        title: 'Не удалось подготовить предпросмотр',
        content: describeError(error),
        isClosable: true,
      });
    }
  };

  // Leaving the review (sent or cancelled) drops the screenshots and frees their previews.
  const closeReview = () => {
    attachments.forEach((item) => item.previewUrl && URL.revokeObjectURL(item.previewUrl));
    setAttachments([]);
    setLeakBlock(null);
    setReviewDraft(null);
  };

  // Ctrl+V of an image anywhere in the review panel attaches it; text pastes are left alone.
  const handlePasteImages = (event: ClipboardEvent) => {
    const images = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'));
    if (images.length === 0) return;

    event.preventDefault();
    void toAttachments(images, attachments.length).then(({ added }) => {
      if (added.length > 0) setAttachments((prev) => [...prev, ...added].slice(0, MAX_ATTACHMENTS));
    });
  };

  const handleConfirmPush = async () => {
    if (!reviewDraft) return;

    try {
      await push({
        ...args,
        payload: {
          issueId: reviewDraft.issueId,
          projectId: reviewDraft.projectId,
          title: reviewDraft.title,
          description: reviewDraft.description,
          ...(leakBlock !== null ? { confirmLeaks: true } : {}),
          ...(attachments.length > 0 ? { attachments: attachments.map(({ name, base64 }) => ({ name, base64 })) } : {}),
        },
      }).unwrap();
      closeReview();
      toaster.add({ name: `subscription-${issue.iid}-ok`, theme: 'success', title: 'Посылка отправлена в bridge', autoHiding: 3000 });
    } catch (error) {
      const message = describeError(error);
      const blocked = leakBlockDetails(message);

      // Stopped by the leak check: show what it found next to the button and let the person confirm, instead of a toast.
      if (blocked !== null) {
        setLeakBlock(blocked);

        return;
      }

      toaster.add({
        name: `subscription-${issue.iid}-error`,
        theme: 'danger',
        title: 'Не удалось отправить посылку',
        content: describeError(error),
        isClosable: true,
      });
    }
  };

  const isMigration = issue.kind === 'migration';

  const handlePull = async () => {
    try {
      const state = await pull(args).unwrap();
      const count = state.pulledFiles;
      const where = isMigration ? 'в целевой репозиторий (ветка задачи)' : 'в ветку задачи';

      toaster.add({
        name: `subscription-${issue.iid}-pulled`,
        theme: 'success',
        title: `Код распакован ${where} — проверьте изменения и закоммитьте сами`,
        content: count === undefined ? undefined : count === 0 ? 'Файлов не изменилось' : `Записано файлов: ${count}`,
        autoHiding: 6000,
      });
    } catch (error) {
      toaster.add({
        name: `subscription-${issue.iid}-error`,
        theme: 'danger',
        title: 'Не удалось получить посылку',
        content: describeError(error),
        isClosable: true,
      });
    }
  };
  const handleReset = async () => {
    try {
      const result = await reset({ ...args, discardFiles }).unwrap();

      setIsResetOpen(false);
      toaster.add({
        name: `subscription-${issue.iid}-reset`,
        theme: 'success',
        title: 'Прогресс сброшен — задачу можно отправить заново',
        content: result.stashed ? 'Файлы результата убраны из ветки в git stash (git stash list; вернуть — git stash pop)' : undefined,
        autoHiding: 8000,
      });
    } catch (error) {
      toaster.add({
        name: `subscription-${issue.iid}-error`,
        theme: 'danger',
        title: 'Не удалось сбросить прогресс',
        content: describeError(error),
        isClosable: true,
      });
    }
  };
  const handlePublish = () => run(
    () => publish({ ...args, payload: { templateId, timeEstimate: timeEstimate || undefined, openMergeRequest: isGitlabTask && openMr ? true : undefined } }).unwrap(),
    'Опубликовано в GitLab',
    'Не удалось опубликовать результат',
  );

  return (
    <div className={style.stepper}>
      <div className={style.steps}>
        {STEP_LABELS.map((label, i) => (
          <div className={`${style.step} ${i === STEP_LABELS.length - 1 ? style.stepLast : ''}`} key={label}>
            <div className={style.stepRow}>
              <span
                aria-current={i === nextIndex ? 'step' : undefined}
                className={`${style.stepDot} ${i <= currentIndex ? style.stepDotDone : ''} ${i === nextIndex ? style.stepDotActive : ''}`}
              >
                {i <= currentIndex ? <Icon data={Check} size={14} /> : i + 1}
              </span>
              {i < STEP_LABELS.length - 1 && <span className={`${style.stepLine} ${i < currentIndex ? style.stepLineDone : ''}`} />}
            </div>
            <Text variant="caption-2" color={i === nextIndex ? 'primary' : 'secondary'} className={style.stepLabel}>
              {label} · {STEP_HINTS[i]}
            </Text>
          </div>
        ))}
      </div>

      {nextIndex === 0 && (
        <div className={style.stepAction}>
          <Text variant="body-2" color="secondary">
            Создаст ветку в локальном репозитории по маске имя-дата-номер задачи.
          </Text>
          <Button view="action" size="m" onClick={handleInit} loading={isIniting} disabled={!!disabledReason} title={disabledReason}>
            <Icon data={CodeFork} size={16} />
            Инициализировать
          </Button>
        </div>
      )}

      {nextIndex === 1 && !reviewDraft && (
        <div className={style.stepAction}>
          <Text variant="body-2" color="secondary">
            Упакует кодовую базу (с подстановкой словаря) и текст задачи в zip, отправит в bridge.
          </Text>
          <Button view="action" size="m" onClick={handleOpenReview} loading={isLoadingDraft} disabled={!!disabledReason} title={disabledReason}>
            <Icon data={ArrowUpFromLine} size={16} />
            Отправить
          </Button>
        </div>
      )}

      {reviewDraft && (
        <div className={style.stepAction} onPaste={handlePasteImages}>
          <Text variant="body-2" color="secondary">
            Проверьте анонимизированный текст задачи перед отправкой — можно исправить прямо здесь.
          </Text>
          <div className={style.publishForm}>
            <TextInput
              label="Заголовок"
              value={reviewDraft.title}
              onUpdate={(title) => {
                setLeakBlock(null);
                setReviewDraft((prev) => (prev ? { ...prev, title } : prev));
              }}
            />
            <textarea
              className={style.templateBody}
              value={reviewDraft.description}
              onChange={(event) => {
                const description = event.target.value;
                setLeakBlock(null);
                setReviewDraft((prev) => (prev ? { ...prev, description } : prev));
              }}
            />
          </div>

          {reviewDraft.migration && (
            <Text variant="caption-2" color="secondary">
              В посылку уйдёт: текущий репозиторий ({reviewDraft.migration.sourcePath}) — {reviewDraft.migration.sourceFiles} файл.; целевой ({reviewDraft.migration.targetPath}) — {reviewDraft.migration.targetFiles} файл.
              Оба — после словаря подстановки.
            </Text>
          )}

          {reviewDraft.leaks.length > 0 && (
            <Alert
              theme="warning"
              view="filled"
              title="Похоже, анонимизация неполная"
              message={(
                <ul className={style.leakList}>
                  {reviewDraft.leaks.map((finding, index) => (
                    // The same value on the same line number turns up in several files — source and position keep the keys unique.
                    <li key={`${finding.source}:${finding.line}:${finding.kind}:${index}`}>
                      {finding.kind}: {finding.match}
                      {finding.source ? ` (${finding.source}:${finding.line})` : ''}
                    </li>
                  ))}
                </ul>
              )}
            />
          )}

          {leakBlock !== null && (
            <Alert
              theme="danger"
              view="filled"
              title="Отправка остановлена: проверка на утечки что-то нашла"
              message={(
                <>
                  {leakBlock ? <div className={style.leakDetails}>{leakBlock}</div> : null}
                  <div>
                    Найдите это место и проверьте значение. Если это не секрет (подстановка вроде <code>{'${TOKEN}'}</code>, пример, тестовая строка) —
                    нажмите «Всё равно отправить». Если настоящий — добавьте его в словарь (Purge) и отправьте заново.
                  </div>
                </>
              )}
            />
          )}

          <ScreenshotAttachments
            value={attachments}
            onChange={(next) => {
              setLeakBlock(null);
              setAttachments(next);
            }}
            disabled={isPushing}
          />

          <div className={style.reviewActions}>
            <Button view={leakBlock !== null ? 'outlined-danger' : 'action'} size="m" onClick={handleConfirmPush} loading={isPushing}>
              <Icon data={ArrowUpFromLine} size={16} />
              {leakBlock !== null ? 'Всё равно отправить' : 'Подтвердить и отправить'}
            </Button>
            <Button view="outlined" size="m" onClick={closeReview} disabled={isPushing}>
              Отмена
            </Button>
          </div>
        </div>
      )}

      {nextIndex === 2 && (
        <div className={style.stepAction}>
          <Text variant="body-2" color="secondary">
            {isMigration
              ? 'Получит результат из bridge и распакует его в целевой репозиторий — на ветку задачи, без коммита (из посылки берётся только target/). Текущий репозиторий не меняется.'
              : 'Получит последнюю посылку из bridge и применит её поверх локального репозитория.'}
          </Text>
          <Button view="action" size="m" onClick={handlePull} loading={isPulling} disabled={!!disabledReason} title={disabledReason}>
            <Icon data={ArrowDownToLine} size={16} />
            Получить
          </Button>
        </div>
      )}

      {isPublishStep && (
        <div className={style.stepAction}>
          <div className={style.publishForm}>
            <Select
              placeholder="Шаблон комментария (необязательно)"
              value={templateId ? [templateId] : []}
              onUpdate={([value]) => setTemplateId(value)}
              options={(config?.commentTemplates ?? []).map((template) => ({ value: template.id, content: template.title }))}
              width="max"
              hasClear
            />
            <TextInput
              label="Оценка времени"
              placeholder="например, 3h"
              value={timeEstimate}
              onUpdate={setTimeEstimate}
              note={timeData?.humanTimeEstimate ? `Текущее значение: ${timeData.humanTimeEstimate}` : 'Текущая оценка не задана'}
            />
            {isGitlabTask && <Checkbox checked={openMr} onUpdate={setOpenMr} content="Открыть MR" />}
          </div>
          <Button view="action" size="m" onClick={handlePublish} loading={isPublishing} disabled={!!disabledReason} title={disabledReason}>
            <Icon data={PaperPlane} size={16} />
            Опубликовать
          </Button>
        </div>
      )}

      {nextIndex >= STEP_LABELS.length && (
        <Text variant="body-2" color="positive">Пайплайн по задаче завершён.</Text>
      )}

      {currentIndex >= 2 && !reviewDraft && (
        <div className={style.stepAction}>
          <Text variant="body-2" color="secondary">
            Результат не устроил? Сбросьте прогресс — задача вернётся на шаг init, и её можно будет отправить заново (с другим описанием или вложениями).
          </Text>
          <Button view="outlined-danger" size="m" onClick={() => setIsResetOpen(true)} disabled={!!disabledReason} title={disabledReason}>
            <Icon data={ArrowRotateLeft} size={16} />
            Сбросить прогресс
          </Button>
        </div>
      )}

      {currentIndex >= 1 && !reviewDraft && (
        <div className={style.stepAction}>
          <Text variant="body-2" color="secondary">
            Внесли правки после ревью? Отправьте новую версию посылки — пайплайн вернётся на шаг pull.
          </Text>
          <Button view="outlined" size="m" onClick={handleOpenReview} loading={isLoadingDraft} disabled={!!disabledReason} title={disabledReason}>
            <Icon data={ArrowUpFromLine} size={16} />
            Отправить повторно
          </Button>
        </div>
      )}

      <Dialog open={isResetOpen} onClose={() => !isResetting && setIsResetOpen(false)} aria-labelledby={`reset-${issue.iid}-title`}>
        <DialogHeader caption="Сбросить прогресс" id={`reset-${issue.iid}-title`} />
        <DialogBody>
          <Text variant="body-2">
            Задача {issue.iid} вернётся на шаг init: отметки об отправке, получении и публикации будут забыты, ветка задачи останется.
            {currentIndex >= 3 ? ' Комментарий, уже опубликованный в GitLab, останется там — сброс его не отзывает.' : ''}
          </Text>
          <div className={style.resetOption}>
            <Checkbox checked={discardFiles} onUpdate={setDiscardFiles} content="Убрать полученные файлы из рабочей копии (в git stash)" />
            <Text variant="caption-2" color="secondary">
              Не удаляются: они откладываются в git stash и возвращаются командой git stash pop. Работает, только если репозиторий сейчас на ветке этой
              задачи; уже сделанные коммиты не трогаются.
            </Text>
          </div>
        </DialogBody>
        <DialogFooter
          onClickButtonCancel={() => setIsResetOpen(false)}
          onClickButtonApply={handleReset}
          textButtonApply="Сбросить"
          textButtonCancel="Отмена"
          propsButtonApply={{ view: 'outlined-danger', loading: isResetting }}
        />
      </Dialog>
    </div>
  );
}

export default IssueStepper;
