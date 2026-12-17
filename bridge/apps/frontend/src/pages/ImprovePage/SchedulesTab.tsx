import { useMemo, useState } from 'react';
import { Pencil, Play, Plus, TrashBin } from '@gravity-ui/icons';
import { Alert, Button, Card, Icon, SegmentedRadioGroup, Select, Skeleton, Switch, Text, TextInput } from '@gravity-ui/uikit';
import { Dialog } from '../../shared/ui/Dialog';
import { Clock } from '@gravity-ui/icons';

import { ALL_CATEGORIES, CATEGORY_LABEL, DEFAULT_CATEGORIES } from './improveLabels';
import { sortSchedulesByRunTime } from './scheduleOrder';
import { formatRelativeTime } from '../../shared/lib/formatRelativeTime';
import { listTimeZones } from '../../shared/lib/timeZones';
import {
  getErrorMessage,
  ImproveSchedule,
  useDeleteImproveScheduleMutation,
  useGetImproveSettingsQuery,
  useListContextsQuery,
  useListImproveSchedulesQuery,
  useRunImproveScheduleNowMutation,
  useSaveImproveScheduleMutation,
  useSaveImproveSettingsMutation,
} from '../../store/api';
import { EmptyState } from '../../widgets/EmptyState';
import { SectionHeader } from '../../widgets/SectionHeader';
import { ReviewModelSelect } from '../WorkerPage/ReviewModelSelect';
import { useModelOptions } from '../WorkerPage/useModelOptions';
import styles from './ImprovePage.module.css';
import { ALL_WEEKDAYS, WEEKDAYS, WEEKEND_DAYS, WORKDAYS } from '../LabPage/weekdays';
import { describeSchedule, formatTime, ScheduleForm, validateScheduleForm } from './improveLabels';

const DEFAULT_FORM: ScheduleForm = { name: 'Ночной запуск', enabled: true, time: '02:00', timezone: 'Europe/Moscow', weekdays: ALL_WEEKDAYS, count: '5', model: 'sonnet' };
type Form = ScheduleForm;

function toForm(schedule: ImproveSchedule): Form {
  return {
    name: schedule.name,
    enabled: schedule.enabled,
    time: formatTime(schedule.hour, schedule.minute),
    timezone: schedule.timezone,
    weekdays: schedule.weekdays?.length ? schedule.weekdays : ALL_WEEKDAYS,
    count: String(schedule.count),
    model: schedule.model,
    kind: schedule.kind,
    categories: schedule.categories ? (schedule.categories.split(',') as ScheduleForm['categories']) : DEFAULT_CATEGORIES,
    autoCreateIssues: schedule.autoCreateIssues,
    autoStartIssues: schedule.autoStartIssues,
    onlyOnNewCommits: schedule.onlyOnNewCommits ?? false,
    contextId: schedule.contextId === null ? '' : String(schedule.contextId),
  };
}

const NO_CONTEXT = '';

const sameDays = (a: number[], b: number[]) => a.length === b.length && [...a].sort().every((day, index) => day === [...b].sort()[index]);

function AutoStartCard() {
  const { options: modelOptions } = useModelOptions();
  const { data } = useGetImproveSettingsQuery();
  const [save, { isLoading }] = useSaveImproveSettingsMutation();

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Автозапуск посылок из Subscription" />
      <Text color="secondary" variant="body-2">
        Посылка, отправленная из reports (Subscription → Push), сразу уходит на worker с выбранной моделью — без ручного «Запустить» на странице Worker.
        Включайте что-то одно: этот переключатель или такой же в самом reports. Посылки, загруженные до включения, не запускаются.
      </Text>
      <div className={styles.toolbar}>
        <Select
          size="m"
          label="Модель:"
          disabled={isLoading || !data}
          value={[data?.autoStartModel ?? 'off']}
          onUpdate={([value]) => void save({ autoStartModel: value === 'off' ? null : value })}
          options={[{ value: 'off', content: 'Выключен' }, ...modelOptions]}
        />
      </div>
    </Card>
  );
}

// A second model reads the result of every run that changes the repository.
function ReviewCard() {
  const { data } = useGetImproveSettingsQuery();
  const [save, { isLoading }] = useSaveImproveSettingsMutation();

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Проверка результата второй моделью" />
      <Text color="secondary" variant="body-2">
        Когда worker закончил задачу, которая меняет репозиторий, выбранная здесь модель читает результат (без права что-либо менять) и, если находит
        ошибки, возвращает работу первой модели с замечаниями — один раз. Проверяет всегда другая модель: если она совпала с моделью запуска, запуск идёт без
        проверки, и причина записана в логе. Если проверяющая модель недоступна, задача всё равно сдаётся — со статусом «проверить не удалось». Разборы
        (анализ) не проверяются. Выключено — всё как прежде.
      </Text>
      <div className={styles.toolbar}>
        <ReviewModelSelect value={data?.reviewModel ?? null} onChange={(reviewModel) => void save({ reviewModel })} width={360} disabled={isLoading || !data} />
      </div>
    </Card>
  );
}

function AutoRepairCard() {
  const { data } = useGetImproveSettingsQuery();
  const [save, { isLoading }] = useSaveImproveSettingsMutation();

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Автоисправление CI" />
      <Text color="secondary" variant="body-2">
        Если CI покраснел на PR, который открыл Improve, bridge сам запускает worker на ветке этого PR: он получает список упавших проверок, чинит и
        пушит исправление в ту же ветку. Не больше двух попыток на PR и по одной на коммит; PR старше трёх дней, закрытые и влитые не трогаются.
      </Text>
      <div className={styles.toolbar}>
        <Switch
          checked={data?.autoRepairCi ?? true}
          disabled={isLoading || !data}
          onUpdate={(autoRepairCi) => void save({ autoRepairCi })}
          content="Чинить CI автоматически"
        />
      </div>
      <Text color="secondary" variant="body-2">
        Перед тем как тратить worker, bridge один раз просит GitHub перезапустить упавшие проверки (флейки проходят сами), а зелёному PR, отставшему от main, подтягивает main. Если PR
        конфликтует с main, worker помочь не может (у него снимок ветки, но не main) — тогда bridge пишет в Telegram. Можно доверить ему и это: закрыть такой PR и сделать задачу заново на
        свежем main (один раз на задачу).
      </Text>
      <div className={styles.toolbar}>
        <Switch
          checked={data?.autoRedoConflicts ?? false}
          disabled={isLoading || !data}
          onUpdate={(autoRedoConflicts) => void save({ autoRedoConflicts })}
          content="При конфликте с main закрывать PR и переделывать задачу"
        />
      </div>
    </Card>
  );
}

const CLARIFY_OPTIONS = [
  { value: 'off', content: 'Выключено' },
  { value: 'costly', content: 'Sonnet/Opus' },
  { value: 'always', content: 'Все запуски' },
];

// A6: ask BEFORE the expensive run, not after.
function ClarifyCard() {
  const { data } = useGetImproveSettingsQuery();
  const [save, { isLoading }] = useSaveImproveSettingsMutation();

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Вопросы до запуска" />
      <Text color="secondary" variant="body-2">
        Запуск стоит минут и токенов, а вопрос, возникший в его конце («вы имели в виду A или B?»), значит «выбросить и переделать». Поэтому перед запуском Haiku
        читает задачу и репозиторий и перечисляет то, что блокирует (не больше трёх вопросов; не то, что видно из репозитория или CLAUDE.md). Если такое есть, запуск ждёт ваших
        ответов на странице «Вопросы» и стартует сам, когда вы ответите на все — ответы попадают в задачу; можно и «Запустить без ответов». Если ничего не блокирует, запуск идёт как раньше.
        «Sonnet/Opus» — только когда модель выбрана вручную и это не Haiku; выбор «auto» не читается (его роутер почти всегда отправляет задачу в Haiku).
      </Text>
      <div className={styles.toolbar}>
        <Text variant="body-2">Читать задачу заранее:</Text>
        <SegmentedRadioGroup
          size="m"
          disabled={isLoading || !data}
          value={data?.clarifyBeforeRun ?? 'off'}
          onUpdate={(value) => void save({ clarifyBeforeRun: value as 'off' | 'costly' | 'always' })}
          options={CLARIFY_OPTIONS}
        />
      </div>
    </Card>
  );
}

// A13: plan a large task before it is done.
function PlanCard() {
  const { data } = useGetImproveSettingsQuery();
  const [save, { isLoading }] = useSaveImproveSettingsMutation();

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="План для крупных задач" />
      <Text color="secondary" variant="body-2">
        Задача, которую маршрутизатор относит к ярусу 3–4, — это день работы или решение по устройству: неверный поворот там стоит дорого. Поэтому сначала worker составляет план —
        шаги, файлы, как понять, что шаг готов, и что может пойти не так, — и присылает его вам в Telegram (и показывает здесь). Работа начинается только после вашего «Выполнять по
        плану»; тогда исполнитель идёт по шагам по порядку и после каждого запускает проверку. «Отклонить» останавливает запуск, ничего не сделав. Касается запусков, которые вы запустили
        сами или расписание; ремонт CI, правка PR из чата и переделка после конфликта не планируются.
      </Text>
      <div className={styles.toolbar}>
        <Switch
          checked={data?.planBeforeRun ?? false}
          disabled={isLoading || !data}
          onUpdate={(planBeforeRun) => void save({ planBeforeRun })}
          content="Сначала план, потом работа — для задач яруса 3–4"
        />
      </div>
    </Card>
  );
}

// A diagnosis issue for a failure cause that keeps repeating.
function FailureIssuesCard() {
  const { data } = useGetImproveSettingsQuery();
  const [save, { isLoading }] = useSaveImproveSettingsMutation();

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Задачи по повторяющимся сбоям" />
      <Text color="secondary" variant="body-2">
        Когда одна и та же причина падений («Проверка перед PR не прошла», лимит, ключ отклонён, слишком большой результат…) повторилась три раза за неделю, Improve заводит на GitHub задачу
        с диагнозом: что повторяется, примеры запусков и что делать. Ярлыка <code>loop</code> у неё нет — Improve её сам не возьмёт, её читает человек. На одну причину — одна задача, пока она
        открыта; после закрытия новая появится не раньше чем через 14 дней. Сбои провайдера модели (5xx, перегрузка) не считаются: они проходят сами.
      </Text>
      <div className={styles.toolbar}>
        <Switch
          checked={data?.autoFileFailureIssues ?? false}
          disabled={isLoading || !data}
          onUpdate={(autoFileFailureIssues) => void save({ autoFileFailureIssues })}
          content="Заводить задачу на GitHub, когда причина сбоев повторяется"
        />
      </div>
    </Card>
  );
}

// A9: the money limit is typed in dollars; an empty or negative value is not saved.
function UsdField({ label, value, disabled, onSave }: { label: string; value: number | undefined; disabled: boolean; onSave: (usd: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value === undefined ? '' : String(value));
  const commit = () => {
    const parsed = Number(shown.replace(',', '.'));

    setText(null);

    if (shown.trim() !== '' && Number.isFinite(parsed) && parsed >= 0 && parsed !== value) onSave(Math.round(parsed * 100) / 100);
  };

  return (
    <label className={styles.usdField}>
      <Text variant="body-2">{label}</Text>
      <TextInput size="m" className={styles.usdInput} disabled={disabled} value={shown} onUpdate={setText} onBlur={commit} controlProps={{ inputMode: 'decimal', 'aria-label': label }} endContent={<Text color="secondary">$</Text>} />
    </label>
  );
}

// The weekly budget: the brake on a runaway bill. 0 = none.
function BudgetCard() {
  const { data } = useGetImproveSettingsQuery();
  const [save, { isLoading }] = useSaveImproveSettingsMutation();
  const budget = data?.weeklyBudgetUsd ?? 0;
  const spent = data?.budgetSpentWeekUsd ?? 0;

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Недельный бюджет" />
      <Text color="secondary" variant="body-2">
        Сколько Improve может потратить за 7 дней. На 80 % приходит предупреждение в Telegram, на 100 % автоматика встаёт на паузу сама (как /pause: новые анализы, запуски по расписанию, автозапуск и
        работа с открытыми PR не стартуют; ручные запуски и слияние работают) и продолжает, когда расход за 7 дней опускается ниже бюджета, бюджет поднят или выключен. 0 — без бюджета.
        Цифра — та, что сообщает Claude CLI (эквивалент цены API), запуски без сообщённой стоимости не считаются, так что это нижняя оценка.
      </Text>
      <div className={styles.toolbar}>
        <UsdField label="Бюджет на 7 дней:" value={data?.weeklyBudgetUsd} disabled={isLoading || !data} onSave={(weeklyBudgetUsd) => void save({ weeklyBudgetUsd })} />
      </div>
      {data && (
        <Text color="secondary" variant="caption-2" data-testid="budget-spent">
          За последние 7 дней Improve потратил около ${spent.toFixed(2)}
          {budget > 0 ? ` из $${budget.toFixed(budget % 1 === 0 ? 0 : 2)} (${Math.round((spent / budget) * 100)} %)` : ' (бюджет не задан)'}.
        </Text>
      )}
    </Card>
  );
}

// A9: the ladder of models.
function EscalationCard() {
  const { data } = useGetImproveSettingsQuery();
  const [save, { isLoading }] = useSaveImproveSettingsMutation();

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Лестница моделей" />
      <Text color="secondary" variant="body-2">
        Если запуск на Haiku не удался (сам, не из-за сбоя worker и не из-за отказа аккаунта), или CI остаётся красным после двух автоисправлений, bridge один раз пробует ещё раз на модели ступенью выше:
        Haiku → Sonnet → Opus. Запуск помечается «эскалация», в «Качестве» видно, сколько таких было и дешевле ли они прямого запуска на сильной модели. Выше Opus и с моделей не из лестницы (gpt, deepseek…) не поднимается.
        Выключено по умолчанию: это тратит тариф без вашего нажатия, поэтому есть лимиты — когда задача или сутки уже обошлись дороже, ступень не запускается, а в Telegram приходит причина.
      </Text>
      <div className={styles.toolbar}>
        <Switch
          checked={data?.escalateOnFailure ?? false}
          disabled={isLoading || !data}
          onUpdate={(escalateOnFailure) => void save({ escalateOnFailure })}
          content="Поднимать на ступень выше после неудачи"
        />
      </div>
      <div className={styles.toolbar}>
        <UsdField label="Лимит на задачу:" value={data?.escalationCapTaskUsd} disabled={isLoading || !data} onSave={(escalationCapTaskUsd) => void save({ escalationCapTaskUsd })} />
        <UsdField label="Лимит на сутки:" value={data?.escalationCapDayUsd} disabled={isLoading || !data} onSave={(escalationCapDayUsd) => void save({ escalationCapDayUsd })} />
      </div>
      {data && (
        <Text color="secondary" variant="caption-2">
          За последние 24 часа Improve потратил около ${(data.escalationSpentDayUsd ?? 0).toFixed(2)} (цифра Claude CLI, эквивалент цены API; запуски без сообщённой стоимости не считаются, так что это нижняя оценка).
        </Text>
      )}
    </Card>
  );
}

const LIMIT_OPTIONS = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ value: String(from + i), content: String(from + i) }));

// The brake on automatic issue filing (the analysis's proposals become issues, and each issue becomes a pull request to read and merge).
function FilingLimitsCard() {
  const { data } = useGetImproveSettingsQuery();
  const [save, { isLoading }] = useSaveImproveSettingsMutation();
  const pick = (key: 'minValue' | 'maxOpenPerCategory' | 'dailyIssueCap') => (values: string[]) => void save({ [key]: Number(values[0]) });

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Лимиты на новые задачи" />
      <Text color="secondary" variant="body-2">
        Анализ оценивает каждое предложение по пользе (1–5) и объёму. Автоматически создаются сначала самые выгодные — с лучшим отношением пользы к
        объёму; слабые, лишние для направления и сверх суточного лимита остаются в анализе с пометкой «придержано» (их можно создать вручную).
      </Text>
      <div className={styles.toolbar}>
        <Select
          size="m"
          label="Мин. польза:"
          disabled={isLoading || !data}
          value={[String(data?.minValue ?? 3)]}
          onUpdate={pick('minValue')}
          options={LIMIT_OPTIONS(1, 5)}
        />
        <Select
          size="m"
          label="Открытых на направление:"
          disabled={isLoading || !data}
          value={[String(data?.maxOpenPerCategory ?? 3)]}
          onUpdate={pick('maxOpenPerCategory')}
          options={LIMIT_OPTIONS(0, 10)}
        />
        <Select
          size="m"
          label="Новых в сутки:"
          disabled={isLoading || !data}
          value={[String(data?.dailyIssueCap ?? 5)]}
          onUpdate={pick('dailyIssueCap')}
          options={LIMIT_OPTIONS(0, 20)}
        />
      </div>
    </Card>
  );
}

export function SchedulesTab() {
  const { options: modelOptions, label: modelLabel } = useModelOptions(true);
  const { data: schedules, isLoading, isError } = useListImproveSchedulesQuery();
  // By the time they run, earliest first (the server returns them in the order they were made).
  const sortedSchedules = useMemo(() => sortSchedulesByRunTime(schedules ?? []), [schedules]);
  const [saveSchedule, { isLoading: isSaving }] = useSaveImproveScheduleMutation();
  const [deleteSchedule] = useDeleteImproveScheduleMutation();
  const [runNow] = useRunImproveScheduleNowMutation();
  const { data: contexts } = useListContextsQuery();
  const [runningId, setRunningId] = useState<number | null>(null);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ImproveSchedule | null>(null);

  const [editing, setEditing] = useState<{ id?: number; form: Form } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleSave = async () => {
    if (!editing) return;

    const input = validateScheduleForm(editing.form);

    if (typeof input === 'string') {
      setError(input);
      return;
    }

    try {
      await saveSchedule({ id: editing.id, input }).unwrap();
      setEditing(null);
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err, 'Не удалось сохранить расписание'));
    }
  };

  const handleToggle = async (schedule: ImproveSchedule, enabled: boolean) => {
    const input = validateScheduleForm({ ...toForm(schedule), enabled });

    setNotice(null);

    if (typeof input === 'string') {
      setError(input);
      return;
    }

    setError(null);
    setTogglingId(schedule.id);

    try {
      await saveSchedule({ id: schedule.id, input }).unwrap();
    } catch (err) {
      setError(getErrorMessage(err, 'Не удалось изменить расписание'));
    } finally {
      setTogglingId(null);
    }
  };

  const handleRunNow = async (schedule: ImproveSchedule) => {
    setNotice(null);
    setError(null);
    setRunningId(schedule.id);

    try {
      const result = await runNow(schedule.id).unwrap();
      setNotice(`Запущено: ${result.started.length ? result.started.map((n) => `#${n}`).join(', ') : 'ничего'}${result.skipped.length ? `; пропущено ${result.skipped.length}` : ''}`);
    } catch (err) {
      setError(getErrorMessage(err, 'Не удалось запустить расписание'));
    } finally {
      setRunningId(null);
    }
  };

  const handleDelete = async () => {
    if (!confirmDelete) return;

    const { id } = confirmDelete;

    setConfirmDelete(null);
    setNotice(null);
    setError(null);
    setDeletingId(id);

    try {
      await deleteSchedule(id).unwrap();
    } catch (err) {
      setError(getErrorMessage(err, 'Не удалось удалить расписание'));
    } finally {
      setDeletingId(null);
    }
  };

  const toggleWeekday = (day: number) =>
    editing &&
    update({ weekdays: (editing.form.weekdays ?? ALL_WEEKDAYS).includes(day) ? (editing.form.weekdays ?? ALL_WEEKDAYS).filter((d) => d !== day) : [...(editing.form.weekdays ?? ALL_WEEKDAYS), day] });

  const update = (patch: Partial<Form>) => editing && setEditing({ ...editing, form: { ...editing.form, ...patch } });

  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <Button view="action" size="m" onClick={() => { setError(null); setEditing({ form: DEFAULT_FORM }); }}>
          <Icon data={Plus} size={16} />
          Новое расписание
        </Button>
      </div>

      {notice && <Alert theme="success" view="filled" message={notice} />}
      {error && !editing && <Alert theme="danger" view="filled" message={error} />}
      {isLoading && <Skeleton style={{ height: 80 }} />}
      {isError && <Alert theme="danger" view="filled" message="Не удалось загрузить расписания" />}

      {schedules && schedules.length === 0 && (
        <EmptyState icon={Clock} title="Расписаний нет" description="Например: каждую ночь в 02:00 запускать 5 самых старых задач с меткой loop." />
      )}

      {sortedSchedules.map((schedule) => (
        <div key={schedule.id} className={styles.row}>
          <div className={styles.rowMain}>
            <Text variant="body-2">{schedule.name}</Text>
            <Text variant="caption-2" color="secondary">
              {describeSchedule(schedule, modelLabel)}
              {typeof schedule.contextId === 'number' && ` · контекст: ${(Array.isArray(contexts) ? contexts : []).find((context) => context.id === schedule.contextId)?.name ?? `#${schedule.contextId}`}`}
            </Text>
            {schedule.lastRunAt && (
              <Text variant="caption-2" color="secondary">
                последний запуск {formatRelativeTime(schedule.lastRunAt)}{schedule.lastResult && ` · ${schedule.lastResult}`}
              </Text>
            )}
          </div>
          <div className={styles.rowActions}>
            <Switch size="m" checked={schedule.enabled} disabled={togglingId === schedule.id} controlProps={{ "aria-label": `Включено: ${schedule.name}` }} onUpdate={(enabled) => void handleToggle(schedule, enabled)} />
            <Button view="flat-secondary" size="s" loading={runningId === schedule.id} disabled={runningId !== null && runningId !== schedule.id} aria-label={`Запустить сейчас: ${schedule.name}`} title="Запустить сейчас" onClick={() => void handleRunNow(schedule)}>
              <Icon data={Play} size={16} />
            </Button>
            <Button view="flat-secondary" size="s" aria-label={`Изменить: ${schedule.name}`} onClick={() => { setError(null); setEditing({ id: schedule.id, form: toForm(schedule) }); }}>
              <Icon data={Pencil} size={16} />
            </Button>
            <Button view="flat-danger" size="s" aria-label={`Удалить: ${schedule.name}`} loading={deletingId === schedule.id} onClick={() => setConfirmDelete(schedule)}>
              <Icon data={TrashBin} size={16} />
            </Button>
          </div>
        </div>
      ))}

      <AutoStartCard />
      <AutoRepairCard />
      <ReviewCard />

      <ClarifyCard />
      <PlanCard />
      <FailureIssuesCard />
      <BudgetCard />
      <EscalationCard />
      <FilingLimitsCard />

      <Dialog open={confirmDelete !== null} onClose={() => setConfirmDelete(null)} maxWidth="s" aria-labelledby="schedule-delete-title">
        <Dialog.Header caption="Удалить расписание" id="schedule-delete-title" />
        <Dialog.Body>
          <Text variant="body-2">Удалить расписание «{confirmDelete?.name}»?</Text>
        </Dialog.Body>
        <Dialog.Footer
          textButtonCancel="Отмена"
          textButtonApply="Удалить"
          propsButtonApply={{ view: 'outlined-danger' }}
          onClickButtonCancel={() => setConfirmDelete(null)}
          onClickButtonApply={() => void handleDelete()}
        />
      </Dialog>

      <Dialog open={editing !== null} onClose={() => setEditing(null)} maxWidth="s" aria-labelledby="schedule-title">
        <Dialog.Header caption={editing?.id ? 'Изменить расписание' : 'Новое расписание'} id="schedule-title" />
        <Dialog.Body>
          {editing && (
            <div className={styles.form}>
              <TextInput label="Название" value={editing.form.name} onUpdate={(name) => update({ name })} />
              <Select
                label="Что запускать"
                value={[editing.form.kind ?? 'issues']}
                onUpdate={([kind]) =>
                  update(
                    kind === 'analysis'
                      ? {
                          kind: 'analysis',
                          // an analysis has no task text to size: it names its model
                          model: editing.form.model === 'auto' ? 'sonnet' : editing.form.model,
                          categories: editing.form.categories ?? DEFAULT_CATEGORIES,
                          autoCreateIssues: editing.form.autoCreateIssues ?? true,
                        }
                      : { kind: 'issues' },
                  )
                }
                options={[
                  { value: 'issues', content: 'Задачи из issues' },
                  { value: 'analysis', content: 'Анализ (по 1 задаче на направление)' },
                ]}
                width="max"
              />
              <div className={styles.timeRow}>
                <TextInput label="Время" value={editing.form.time} onUpdate={(time) => update({ time })} controlProps={{ type: 'time', 'aria-label': 'Время запуска' }} />
                {editing.form.kind !== 'analysis' && <TextInput label="Задач" value={editing.form.count} onUpdate={(count) => update({ count })} controlProps={{ type: 'number', min: 1, max: 20, 'aria-label': 'Количество задач' }} />}
              </div>
              <Select
                label="Часовой пояс"
                value={[editing.form.timezone]}
                onUpdate={([timezone]) => update({ timezone })}
                options={listTimeZones(editing.form.timezone).map((zone) => ({ value: zone, content: zone }))}
                filterable
                width="max"
              />
              <Text variant="body-2">Дни недели</Text>
              <div role="group" aria-label="Готовые наборы дней" style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {[
                  { label: 'Каждый день', days: ALL_WEEKDAYS },
                  { label: 'Будни', days: WORKDAYS },
                  { label: 'Выходные', days: WEEKEND_DAYS },
                ].map(({ label, days }) => (
                  <Button key={label} size="s" view="flat-secondary" selected={sameDays(editing.form.weekdays ?? ALL_WEEKDAYS, days)} onClick={() => update({ weekdays: days })}>
                    {label}
                  </Button>
                ))}
              </div>
              <div role="group" aria-label="Дни недели" style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {WEEKDAYS.map(({ day, short }) => {
                  const on = (editing.form.weekdays ?? ALL_WEEKDAYS).includes(day);

                  return (
                    <Button key={day} size="s" view={on ? 'action' : 'outlined'} selected={on} onClick={() => toggleWeekday(day)}>
                      {short}
                    </Button>
                  );
                })}
              </div>
              <Select
                label="Модель"
                value={[editing.form.model]}
                onUpdate={([model]) => update({ model })}
                options={editing.form.kind === 'analysis' ? modelOptions.filter((option) => option.value !== 'auto') : modelOptions}
                width="max"
              />
              {editing.form.model === 'auto' && (
                <Text variant="caption-2" color="secondary">
                  Для каждой задачи модель выберет маршрутизатор (Lab → «Маршрутизатор»: ярусы и правила «слова → строго заданная модель»).
                </Text>
              )}
              <Select
                label="Контекст"
                value={[editing.form.contextId ?? NO_CONTEXT]}
                onUpdate={([contextId]) => update({ contextId: contextId ?? NO_CONTEXT })}
                options={[{ value: NO_CONTEXT, content: 'Без контекста' }, ...(Array.isArray(contexts) ? contexts : []).map((context) => ({ value: String(context.id), content: context.name }))]}
                width="max"
              />
              <Text variant="caption-2" color="secondary">
                Сохранённый контекст со страницы Context (договорённости, что не предлагать, о чём уже думали) прикладывается к каждому ночному запуску: worker получает его текст перед задачей. Контекст копируется в задачу в момент запуска.
              </Text>
              {editing.form.kind === 'analysis' && (
                <>
                  <Select
                    label="Направления"
                    multiple
                    value={editing.form.categories ?? []}
                    onUpdate={(categories) => update({ categories: categories as ScheduleForm['categories'] })}
                    options={ALL_CATEGORIES.map((value) => ({ value, content: CATEGORY_LABEL[value] }))}
                    width="max"
                  />
                  <Switch checked={editing.form.autoStartIssues ?? false} onUpdate={(autoStartIssues) => update({ autoStartIssues })} content="И сразу брать в работу" />
                  <Switch checked={editing.form.autoCreateIssues ?? true} onUpdate={(autoCreateIssues) => update({ autoCreateIssues })} content="Сразу создавать issues" />
                  <Switch checked={editing.form.onlyOnNewCommits ?? false} onUpdate={(onlyOnNewCommits) => update({ onlyOnNewCommits })} content="Только если в ветке появились новые коммиты" />
                </>
              )}
              <Switch checked={editing.form.enabled} onUpdate={(enabled) => update({ enabled })} content="Включено" />
              {error && <Alert theme="danger" view="filled" message={error} />}
            </div>
          )}
        </Dialog.Body>
        <Dialog.Footer
          textButtonCancel="Отмена"
          textButtonApply="Сохранить"
          propsButtonApply={{ loading: isSaving }}
          onClickButtonCancel={() => setEditing(null)}
          onClickButtonApply={() => void handleSave()}
        />
      </Dialog>
    </div>
  );
}
