import { useEffect, useState } from 'react';
import { Alert, Button, Card, SegmentedRadioGroup, Switch, Text, TextInput } from '@gravity-ui/uikit';

import { describeApiError, type IncomeOverview, type IncomeSettingsPatch, useUpdateIncomeSettingsMutation } from '../../store/api';
import { type SettingsDraft, changesOf, draftOf, moveModel, problemsOf } from './settingsForm';
import styles from './IncomePage.module.css';

const WEEKDAYS = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];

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

// Every value here is the owner's to change at any time (INCOME-PLAN.md): the hours follow how busy he is, the minimums and the model budget follow the tests.
export function SettingsTab({ overview }: { overview: IncomeOverview }) {
  const [draft, setDraft] = useState<SettingsDraft>(() => draftOf(overview.settings));
  const [save, saving] = useUpdateIncomeSettingsMutation();
  const [saved, setSaved] = useState(false);

  useEffect(() => setDraft(draftOf(overview.settings)), [overview.settings]);

  const problems = problemsOf(draft);
  const changes: IncomeSettingsPatch = changesOf(overview.settings, draft);
  const dirty = Object.keys(changes).length > 0;
  const set = (patch: Partial<SettingsDraft>) => {
    setSaved(false);
    setDraft((current) => ({ ...current, ...patch }));
  };
  const free = overview.modelChoices.filter((name) => !draft.models.includes(name));

  const submit = async () => {
    try {
      await save(changes).unwrap();
      setSaved(true);
    } catch {
      // Shown from the mutation's own error below.
    }
  };

  return (
    <div className={styles.stack}>
      <Card className={styles.card}>
        <Text variant="subheader-2">Работа</Text>
        <Switch checked={draft.enabled} onUpdate={(enabled) => set({ enabled })} content="Модуль включён (расписание; страница работает всегда)" />
        <NumberField
          label="Часов в неделю на новое"
          value={draft.hoursPerWeek}
          onChange={(hoursPerWeek) => set({ hoursPerWeek })}
          hint="Под это время подбирается первый шаг идеи."
        />
        <NumberField
          label="Минимальная ставка, ₽/ч"
          value={draft.minHourlyRate}
          onChange={(minHourlyRate) => set({ minHourlyRate })}
          hint="Пусто — без ограничения."
        />
        <NumberField
          label="Минимальный бюджет заказа, ₽"
          value={draft.minProjectBudget}
          onChange={(minProjectBudget) => set({ minProjectBudget })}
          hint="Пусто — без ограничения."
        />
        <div className={styles.field}>
          <Text variant="body-2">Удалённо</Text>
          <SegmentedRadioGroup
            value={draft.remote}
            onUpdate={(remote) => set({ remote: remote as SettingsDraft['remote'] })}
            options={[
              { value: 'preferred', content: 'желательно' },
              { value: 'required', content: 'только' },
              { value: 'any', content: 'всё равно' },
            ]}
          />
        </div>
      </Card>

      <Card className={styles.card}>
        <Text variant="subheader-2">Модели и бюджет</Text>
        <NumberField
          label="Запросов к моделям в неделю"
          value={draft.weeklyLlmLimit}
          onChange={(weeklyLlmLimit) => set({ weeklyLlmLimit })}
          hint="Сверх этого модуль до конца недели работает без модели."
        />
        <Text variant="body-2">Модели по порядку (следующая берётся, когда предыдущая не ответила)</Text>
        {draft.models.length === 0 ? (
          <Text color="secondary">Список пуст: модуль будет работать без модели.</Text>
        ) : (
          <ol className={styles.plainList}>
            {draft.models.map((name, index) => (
              <li key={name} className={styles.row}>
                <Text variant="body-2">
                  {index + 1}. {name}
                </Text>
                <Button
                  view="flat"
                  size="s"
                  aria-label={`${name}: выше`}
                  disabled={index === 0}
                  onClick={() => set({ models: moveModel(draft.models, index, -1) })}
                >
                  ↑
                </Button>
                <Button
                  view="flat"
                  size="s"
                  aria-label={`${name}: ниже`}
                  disabled={index === draft.models.length - 1}
                  onClick={() => set({ models: moveModel(draft.models, index, 1) })}
                >
                  ↓
                </Button>
                <Button view="flat-danger" size="s" aria-label={`${name}: убрать`} onClick={() => set({ models: draft.models.filter((m) => m !== name) })}>
                  Убрать
                </Button>
              </li>
            ))}
          </ol>
        )}
        {draft.models.length === 1 && (
          <Alert
            theme="warning"
            message="В пуле одна модель: когда она не ответит, модуль пойдёт без модели. В пуле всегда должен быть выбор — добавьте вторую."
          />
        )}
        {free.length > 0 && (
          <div className={styles.row}>
            {free.map((name) => (
              <Button key={name} size="s" onClick={() => set({ models: [...draft.models, name] })}>
                + {name}
              </Button>
            ))}
          </div>
        )}
      </Card>

      <Card className={styles.card}>
        <Text variant="subheader-2">Расписание</Text>
        <NumberField
          label="Час подборки (0–23)"
          value={draft.digestHour}
          onChange={(digestHour) => set({ digestHour })}
          hint={`Часовой пояс: ${overview.settings.timezone}.`}
        />
        <NumberField label="Идей за раз (3–5)" value={draft.ideasPerRun} onChange={(ideasPerRun) => set({ ideasPerRun })} />
        <NumberField label="Сколько в подборке" value={draft.digestSize} onChange={(digestSize) => set({ digestSize })} />
        <div className={styles.field}>
          <Text variant="body-2">День идей</Text>
          <SegmentedRadioGroup
            value={draft.ideasWeekday}
            onUpdate={(ideasWeekday) => set({ ideasWeekday })}
            options={WEEKDAYS.map((day, index) => ({
              value: String(index + 1),
              content: day.slice(0, 2),
            }))}
          />
          <Text color="secondary">{WEEKDAYS[Number(draft.ideasWeekday) - 1]}</Text>
        </div>
      </Card>

      {problems.length > 0 && <Alert theme="warning" message={problems.join(' ')} />}
      {saving.error && <Alert theme="danger" message={describeApiError(saving.error)} />}
      {saved && !dirty && <Alert theme="success" message="Сохранено." />}
      <div className={styles.row}>
        <Button view="action" size="l" onClick={submit} loading={saving.isLoading} disabled={!dirty || problems.length > 0}>
          Сохранить
        </Button>
        <Button size="l" disabled={!dirty} onClick={() => setDraft(draftOf(overview.settings))}>
          Отменить
        </Button>
      </div>
    </div>
  );
}
