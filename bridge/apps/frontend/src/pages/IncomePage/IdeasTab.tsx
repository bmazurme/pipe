import { useState } from 'react';
import { Alert, Button, Card, Label, SegmentedRadioGroup, Skeleton, Text, TextInput } from '@gravity-ui/uikit';

import {
  describeApiError,
  type IncomeIdea,
  useDevelopIncomeIdeaMutation,
  useGenerateIncomeIdeasMutation,
  useGetIncomeIdeasQuery,
  useMarkIncomeIdeaMutation,
} from '../../store/api';
import styles from './IncomePage.module.css';

const POLL_WHILE_RUNNING_MS = 3000;

type Filter = 'active' | 'liked' | 'disliked' | 'hidden';

const FILTERS: Array<{ value: Filter; content: string }> = [
  { value: 'active', content: 'новые и 👍' },
  { value: 'liked', content: '👍' },
  { value: 'disliked', content: '👎' },
  { value: 'hidden', content: 'скрытые' },
];

const shown = (idea: IncomeIdea, filter: Filter) => (filter === 'active' ? idea.status === 'new' || idea.status === 'liked' : idea.status === filter);

function Field({ label, text }: { label: string; text: string }) {
  if (!text) return null;

  return (
    <Text as="div">
      <Text variant="body-2">{label}: </Text>
      {text}
    </Text>
  );
}

function IdeaCard({ idea, busy }: { idea: IncomeIdea; busy: boolean }) {
  const [note, setNote] = useState('');
  const [mark, marking] = useMarkIncomeIdeaMutation();
  const [develop, developing] = useDevelopIncomeIdeaMutation();
  const error = marking.error ?? developing.error;

  return (
    <Card className={styles.card} aria-label={`Идея: ${idea.title}`}>
      <div className={styles.row}>
        <Text variant="subheader-2" className={styles.grow}>
          {idea.title}
        </Text>
        {idea.iteration > 1 && <Label theme="info">{`версия ${idea.iteration}`}</Label>}
        {idea.status === 'liked' && <Label theme="success">👍</Label>}
        {idea.status === 'disliked' && <Label theme="danger">👎</Label>}
        <Text color="secondary">
          {idea.model} · {new Date(idea.createdAt).toLocaleDateString('ru-RU')}
        </Text>
      </div>
      <Field label="Проблема" text={idea.problem} />
      <Field label="Для кого" text={idea.audience} />
      <Field label="Почему вы" text={idea.whyOwner} />
      <Field label="Первый шаг" text={idea.firstStep} />
      <Field label="Проверка спроса за неделю" text={idea.validation} />
      <Field label="Доход" text={idea.revenue} />
      {idea.effortHours !== null && <Field label="До первой версии" text={`≈ ${idea.effortHours} ч`} />}
      {idea.feedbackNote && <Field label="Ваш комментарий" text={idea.feedbackNote} />}
      <TextInput
        value={note}
        onUpdate={setNote}
        placeholder="Почему 👎 или что изменить при развитии (необязательно)"
        controlProps={{ 'aria-label': `${idea.title}: комментарий`, maxLength: 1000 }}
      />
      <div className={styles.row}>
        <Button
          aria-label={`${idea.title}: нравится`}
          selected={idea.status === 'liked'}
          onClick={() => mark({ id: idea.id, status: 'liked', ...(note.trim() ? { note } : {}) })}
        >
          👍
        </Button>
        <Button
          aria-label={`${idea.title}: не нравится`}
          selected={idea.status === 'disliked'}
          onClick={() => mark({ id: idea.id, status: 'disliked', ...(note.trim() ? { note } : {}) })}
        >
          👎
        </Button>
        <Button
          view="action"
          loading={developing.isLoading}
          disabled={busy}
          onClick={async () => {
            try {
              await develop({ id: idea.id, ...(note.trim() ? { note } : {}) }).unwrap();
              setNote('');
            } catch {
              // Shown from the mutation's own error below.
            }
          }}
        >
          Развить
        </Button>
        {idea.status === 'hidden' ? (
          <Button view="flat" onClick={() => mark({ id: idea.id, status: 'new' })}>
            Вернуть
          </Button>
        ) : (
          <Button view="flat" onClick={() => mark({ id: idea.id, status: 'hidden' })}>
            Скрыть
          </Button>
        )}
      </div>
      {error && <Alert theme="danger" message={describeApiError(error)} />}
    </Card>
  );
}

// Startup ideas by the owner's profile (INCOME-PLAN.md, stage 3): a weekly run, «Придумать сейчас», and on each idea 👍/👎 with a word why — it goes into
// the next question — and «Развить», the next, more concrete version. Every question went through the module's dictionary and its weekly budget.
export function IdeasTab() {
  const [filter, setFilter] = useState<Filter>('active');
  const [polling, setPolling] = useState(false);
  const ideas = useGetIncomeIdeasQuery(undefined, { pollingInterval: polling ? POLL_WHILE_RUNNING_MS : 0 });
  const [generate, generating] = useGenerateIncomeIdeasMutation();
  const running = ideas.data?.running ?? false;

  if (polling !== running) setPolling(running);

  const list = (ideas.data?.ideas ?? []).filter((idea) => shown(idea, filter));
  const budget = ideas.data?.budget;

  return (
    <div className={styles.stack}>
      <Card className={styles.card}>
        <div className={styles.row}>
          <Text variant="subheader-2" className={styles.grow}>
            Идеи стартапов
          </Text>
          <Button view="action" onClick={() => generate()} loading={generating.isLoading || running} disabled={running}>
            Придумать сейчас
          </Button>
        </div>
        <Text color="secondary">
          Раз в неделю модель предлагает идеи по вашему профилю, правилам и прошлым 👍/👎. Всё, что ушло в модель, обезличено словарём модуля. Идеи приходят и в
          Telegram — с кнопками; ответ на идею — комментарий к ней, ответ на сводку — новое правило; /income — состояние и команды.
        </Text>
        {running && <Alert theme="info" message="Модель придумывает идеи — это может занять несколько минут." />}
        {ideas.data?.lastStatus && !running && (
          <Text color="secondary">
            Последний запуск{ideas.data.lastAt ? ` ${new Date(ideas.data.lastAt).toLocaleString('ru-RU')}` : ''}: {ideas.data.lastStatus}
          </Text>
        )}
        {budget && (
          <Text color={budget.used >= budget.limit ? 'danger' : 'secondary'}>
            Запросов к моделям на этой неделе: {budget.used} из {budget.limit}
          </Text>
        )}
        {generating.error && <Alert theme="danger" message={describeApiError(generating.error)} />}
      </Card>

      <SegmentedRadioGroup value={filter} onUpdate={(value) => setFilter(value as Filter)} options={FILTERS} />

      {ideas.isLoading && <Skeleton style={{ height: 120 }} />}
      {ideas.error && <Alert theme="danger" message={describeApiError(ideas.error)} />}
      {ideas.data && list.length === 0 && <Text color="secondary">Здесь пока пусто.</Text>}
      {list.map((idea) => (
        <IdeaCard key={idea.id} idea={idea} busy={running} />
      ))}
    </div>
  );
}
