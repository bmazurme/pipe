import { useState } from 'react';
import { Alert, Button, Card, Label, SegmentedRadioGroup, Skeleton, Text } from '@gravity-ui/uikit';

import { describeApiError, type IncomeGrant, useCheckIncomeGrantsMutation, useGetIncomeGrantsQuery, useMarkIncomeGrantMutation } from '../../store/api';
import styles from './IncomePage.module.css';

type Filter = 'open' | 'interesting' | 'all' | 'hidden';

const FILTERS: Array<{ value: Filter; content: string }> = [
  { value: 'open', content: 'открыт приём' },
  { value: 'interesting', content: 'интересно' },
  { value: 'all', content: 'все' },
  { value: 'hidden', content: 'скрытые' },
];

const shown = (grant: IncomeGrant, filter: Filter) => {
  if (filter === 'hidden') return grant.mark === 'hidden';
  if (grant.mark === 'hidden') return false;
  if (filter === 'open') return grant.isOpen;
  if (filter === 'interesting') return grant.mark === 'interesting';

  return true;
};

const day = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ru-RU') : 'никогда');

function GrantCard({ grant }: { grant: IncomeGrant }) {
  const [mark, marking] = useMarkIncomeGrantMutation();

  return (
    <Card className={styles.card} aria-label={`Грант: ${grant.title}`}>
      <div className={styles.row}>
        <Text variant="subheader-2" className={styles.grow}>
          <a href={grant.url} target="_blank" rel="noreferrer">
            {grant.title}
          </a>
        </Text>
        {grant.isOpen ? <Label theme="success">приём открыт</Label> : <Label>закрыт</Label>}
        {grant.deadline && <Label theme={grant.isOpen ? 'warning' : 'normal'}>{`до ${day(grant.deadline)}`}</Label>}
        {grant.mark === 'interesting' && <Label theme="info">интересно</Label>}
      </div>
      {grant.summary && <Text>{grant.summary}</Text>}
      <Text color="secondary">Источник говорит: {grant.status || '—'}</Text>
      <div className={styles.row}>
        {grant.mark === 'interesting' ? (
          <Button onClick={() => mark({ id: grant.id, mark: 'new' })}>Не интересно</Button>
        ) : (
          <Button view="action" onClick={() => mark({ id: grant.id, mark: 'interesting' })}>
            Интересно
          </Button>
        )}
        {grant.mark === 'hidden' ? (
          <Button view="flat" onClick={() => mark({ id: grant.id, mark: 'new' })}>
            Вернуть
          </Button>
        ) : (
          <Button view="flat" onClick={() => mark({ id: grant.id, mark: 'hidden' })}>
            Скрыть
          </Button>
        )}
      </div>
      {marking.error && <Alert theme="danger" message={describeApiError(marking.error)} />}
    </Card>
  );
}

// Grants (INCOME-PLAN.md §12): the module only collects calls and hands them over — no model, no score. «Интересно» = a reminder a week and a day
// before the deadline. Each source's state is shown, so a source that stopped answering is seen here, not guessed.
export function GrantsTab() {
  const [filter, setFilter] = useState<Filter>('open');
  const grants = useGetIncomeGrantsQuery();
  const [check, checking] = useCheckIncomeGrantsMutation();
  const list = (grants.data?.grants ?? []).filter((grant) => shown(grant, filter));

  return (
    <div className={styles.stack}>
      <Card className={styles.card}>
        <div className={styles.row}>
          <Text variant="subheader-2" className={styles.grow}>
            Гранты и конкурсы
          </Text>
          <Button onClick={() => check()} loading={checking.isLoading}>
            Проверить сейчас
          </Button>
        </div>
        <Text color="secondary">
          Модуль только собирает приёмы заявок из источников и сообщает об открытых — решаете вы. Отметьте «Интересно», и я напомню за неделю и за день до
          срока. Источники проверяются раз в сутки.
        </Text>
        {grants.data && (
          <ul className={styles.plainList} aria-label="Источники">
            {grants.data.sources.map((source) => (
              <li key={source.key} className={styles.row}>
                <a href={source.homepage} target="_blank" rel="noreferrer">
                  {source.name}
                </a>
                {source.lastError ? (
                  <Label theme="danger">не читается</Label>
                ) : source.lastOkAt ? (
                  <Label theme="success">{`ок · ${source.items}`}</Label>
                ) : (
                  <Label>ещё не проверялся</Label>
                )}
                <Text color="secondary">последний ответ: {when(source.lastOkAt)}</Text>
                {source.lastError && <Text color="danger">{source.lastError}</Text>}
              </li>
            ))}
          </ul>
        )}
        {checking.data && (
          <Text color="secondary">
            Проверено:{' '}
            {checking.data.map((result) => (result.ok ? `${result.key} — ${result.items}, открылось ${result.opened}` : `${result.key} — ошибка`)).join('; ')}
          </Text>
        )}
        {checking.error && <Alert theme="danger" message={describeApiError(checking.error)} />}
      </Card>

      <SegmentedRadioGroup value={filter} onUpdate={(value) => setFilter(value as Filter)} options={FILTERS} />

      {grants.isLoading && <Skeleton style={{ height: 120 }} />}
      {grants.error && <Alert theme="danger" message={describeApiError(grants.error)} />}
      {grants.data && list.length === 0 && <Text color="secondary">Здесь пока пусто.</Text>}
      {list.map((grant) => (
        <GrantCard key={grant.id} grant={grant} />
      ))}
    </div>
  );
}
