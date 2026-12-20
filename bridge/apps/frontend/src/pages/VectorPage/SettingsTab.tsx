import { useState } from 'react';
import { Alert, Button, Card, Checkbox, SegmentedRadioGroup, Text, TextInput } from '@gravity-ui/uikit';

import { Dialog } from '../../shared/ui/Dialog';
import { describeApiError, type VectorOverview, useUpdateVectorSettingsMutation } from '../../store/api';
import { MAX_QUESTIONS_PER_DAY, MAX_SPRINT_ITEMS, MIN_SPRINT_ITEMS, MODEL_CHOICES, type SettingsDraft, changesOf, draftOf, moveModel, problemsOf } from './settingsForm';
import { useSettledRefetch } from './useSettledRefetch';
import { WEEKDAYS, WEEKDAYS_SHORT } from './vectorLabels';
import styles from './VectorPage.module.css';

function NumberField({ label, value, onChange, hint }: { label: string; value: string; onChange: (value: string) => void; hint?: string }) {
  return (
    <label className={styles.field}>
      <Text variant="body-2">{label}</Text>
      <TextInput size="m" type="number" value={value} onUpdate={onChange} controlProps={{ 'aria-label': label, inputMode: 'numeric' }} />
      {hint && (
        <Text variant="body-1" color="secondary">
          {hint}
        </Text>
      )}
    </label>
  );
}

function ModelsEditor({ models, onChange }: { models: string[]; onChange: (models: string[]) => void }) {
  const free = MODEL_CHOICES.filter((name) => !models.includes(name));

  return (
    <div className={styles.form}>
      <Text variant="body-2">Модели, которые строят профиль (по порядку: следующая берётся, когда предыдущая не ответила)</Text>
      {models.length === 0 ? (
        <Text color="secondary">Список пуст: профиль строится по счётчикам, без модели.</Text>
      ) : (
        <ol className={styles.plainList}>
          {models.map((name, index) => (
            <li key={name} className={styles.actions}>
              <Text variant="body-2">
                {index + 1}. {name}
              </Text>
              <Button view="flat" size="s" aria-label={`${name}: выше`} disabled={index === 0} onClick={() => onChange(moveModel(models, index, -1))}>
                ↑
              </Button>
              <Button view="flat" size="s" aria-label={`${name}: ниже`} disabled={index === models.length - 1} onClick={() => onChange(moveModel(models, index, 1))}>
                ↓
              </Button>
              <Button view="flat-danger" size="s" aria-label={`${name}: убрать`} onClick={() => onChange(models.filter((other) => other !== name))}>
                ✕
              </Button>
            </li>
          ))}
        </ol>
      )}
      {models.length === 1 && (
        <Alert theme="warning" view="outlined" message="В списке одна модель: если она недоступна, профиль строится по счётчикам. Добавьте ещё одну для запасного пути." />
      )}
      {free.length > 0 && (
        <div className={styles.actions}>
          <Text color="secondary">Добавить:</Text>
          {free.map((name) => (
            <Button key={name} size="s" view="outlined" onClick={() => onChange([...models, name])}>
              + {name}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function ConfirmAnswers({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  return (
    <Dialog open onClose={onCancel} maxWidth="s" aria-labelledby="vector-answers-title">
      <Dialog.Header caption="Показывать ответы интервью моделям?" id="vector-answers-title" />
      <Dialog.Body>
        <div className={styles.form}>
          <Text>
            Ответы на вопросы интервью называют клиентов, сделки и деньги. Если разрешить, их текст уйдёт модели (через воркер) при построении профиля. Пока выключено, ответы учитываются только по длине и цифрам.
          </Text>
        </div>
      </Dialog.Body>
      <Dialog.Footer textButtonCancel="Отмена" textButtonApply="Разрешить" onClickButtonCancel={onCancel} onClickButtonApply={onConfirm} />
    </Dialog>
  );
}

// The module's settings, the same ones the /vector_… commands change. Not here on purpose: whether new repositories are private (always), the GitHub accounts and the chat.
export function SettingsTab({ overview }: { overview: VectorOverview }) {
  const stored = overview.settings;
  const [save, saving] = useUpdateVectorSettingsMutation();
  const settle = useSettledRefetch();
  const [draft, setDraft] = useState<SettingsDraft>(() => draftOf(stored));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const change = <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => {
    setSaved(false);
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const patch = changesOf(stored, draft);
  const dirty = Object.keys(patch).length > 0;
  const problems = problemsOf(draft);

  const send = async () => {
    setError(null);
    setConfirming(false);

    try {
      await save(patch).unwrap();
      setSaved(true);

      // A changed permission to read the answers makes the server rebuild the profile.
      if (patch.answersToModel !== undefined) settle();
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  const submit = () => {
    if (patch.answersToModel === true) setConfirming(true);
    else void send();
  };

  return (
    <div className={styles.stack}>
      <Card view="outlined" className={styles.card}>
        <Text variant="subheader-2">Общее</Text>
        <Checkbox size="m" checked={draft.enabled} onUpdate={(value) => change('enabled', value)} content="Vector включён (чтение GitHub, вопросы и спринты)" />
        <Checkbox size="m" checked={draft.llmEnabled} onUpdate={(value) => change('llmEnabled', value)} content="Уточнять профиль моделью (иначе — только счётчики)" />
        <Checkbox
          size="m"
          checked={draft.answersToModel}
          onUpdate={(value) => change('answersToModel', value)}
          content="Показывать модели ответы интервью (они называют клиентов, сделки и деньги)"
        />
        <ModelsEditor models={draft.models} onChange={(models) => change('models', models)} />
        <label className={styles.field}>
          <Text variant="body-2">Часовой пояс</Text>
          <TextInput size="m" value={draft.timezone} onUpdate={(value) => change('timezone', value)} controlProps={{ 'aria-label': 'Часовой пояс' }} />
          <Text variant="body-1" color="secondary">
            Пояс IANA, например Europe/Moscow: по нему считаются часы вопросов и день спринта.
          </Text>
        </label>
      </Card>

      <Card view="outlined" className={styles.card}>
        <Text variant="subheader-2">Интервью</Text>
        <div className={styles.fields}>
          <NumberField label="Вопросов в день" value={draft.questionsPerDay} onChange={(value) => change('questionsPerDay', value)} hint={`0 — без интервью, не больше ${MAX_QUESTIONS_PER_DAY}`} />
          <NumberField label="Вопросы с часа" value={draft.questionFromHour} onChange={(value) => change('questionFromHour', value)} hint="0–23, по часовому поясу" />
          <NumberField label="Вопросы до часа" value={draft.questionToHour} onChange={(value) => change('questionToHour', value)} hint="1–24, позже «с»" />
        </div>
      </Card>

      <Card view="outlined" className={styles.card}>
        <Text variant="subheader-2">Недельный спринт</Text>
        <Checkbox size="m" checked={draft.sprintEnabled} onUpdate={(value) => change('sprintEnabled', value)} content="Присылать спринт каждую неделю" />
        <div className={styles.form}>
          <Text variant="body-2">День</Text>
          <SegmentedRadioGroup
            size="m"
            value={String(draft.sprintWeekday)}
            onUpdate={(value) => change('sprintWeekday', Number(value))}
            options={WEEKDAYS.map((name, index) => ({ value: String(index + 1), content: WEEKDAYS_SHORT[index], title: name }))}
          />
        </div>
        <div className={styles.fields}>
          <NumberField label="Час спринта" value={draft.sprintHour} onChange={(value) => change('sprintHour', value)} hint="0–21, по часовому поясу" />
          <NumberField label="Пунктов в спринте" value={draft.sprintItems} onChange={(value) => change('sprintItems', value)} hint={`${MIN_SPRINT_ITEMS}–${MAX_SPRINT_ITEMS}, последний — практика`} />
        </div>
      </Card>

      <Text variant="body-1" color="secondary">
        Аккаунты GitHub и чат для спринтов меняются в Telegram: /vector_github и /vector_chat. Новые репозитории всегда создаются приватными.
      </Text>

      {problems.length > 0 && dirty && (
        <Alert theme="warning" view="outlined" title="Проверьте значения" message={problems.join(' ')} />
      )}
      {error && <Alert theme="danger" view="filled" title="Не удалось сохранить" message={error} />}
      {saved && <Alert theme="success" view="filled" message="Сохранено." />}

      <div className={styles.actions}>
        <Button view="action" size="l" loading={saving.isLoading} disabled={!dirty || problems.length > 0} onClick={submit}>
          Сохранить
        </Button>
        <Button view="flat" size="l" disabled={!dirty || saving.isLoading} onClick={() => setDraft(draftOf(stored))}>
          Сбросить изменения
        </Button>
      </div>

      {confirming && <ConfirmAnswers onCancel={() => setConfirming(false)} onConfirm={() => void send()} />}
    </div>
  );
}
