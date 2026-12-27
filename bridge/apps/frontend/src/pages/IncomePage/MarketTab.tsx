import { useState } from 'react';
import { Alert, Button, Card, Label, SegmentedRadioGroup, Skeleton, Text } from '@gravity-ui/uikit';

import { describeApiError, type IncomeMarketTerm, useCheckIncomeMarketMutation, useGetIncomeMarketQuery } from '../../store/api';
import styles from './IncomePage.module.css';

type Sort = 'share' | 'rising' | 'falling' | 'mine';

const SORTS: Array<{ value: Sort; content: string }> = [
  { value: 'share', content: 'чаще всего' },
  { value: 'rising', content: 'растёт' },
  { value: 'falling', content: 'падает' },
  { value: 'mine', content: 'из профиля' },
];

const pct = (share: number) => `${Math.round(share * 100)}%`;
const points = (change: number) => `${change >= 0 ? '+' : '−'}${Math.abs(Math.round(change * 100))} п.п.`;

function ordered(terms: IncomeMarketTerm[], sort: Sort): IncomeMarketTerm[] {
  const seen = terms.filter((t) => t.countNow > 0 || t.countBefore > 0);

  if (sort === 'rising') return seen.filter((t) => (t.change ?? 0) > 0).sort((a, b) => (b.change ?? 0) - (a.change ?? 0));
  if (sort === 'falling') return seen.filter((t) => (t.change ?? 0) < 0).sort((a, b) => (a.change ?? 0) - (b.change ?? 0));
  if (sort === 'mine') return terms.filter((t) => t.inProfile);

  return seen;
}

// The market as data (INCOME-PLAN.md §12): the share of postings on remote job boards that mention each term, in the last 4 weeks against the 4
// before. No posting is shown — only the trend. The same numbers go (as aggregates) into the ideas' prompt.
export function MarketTab() {
  const [sort, setSort] = useState<Sort>('share');
  const market = useGetIncomeMarketQuery();
  const [check, checking] = useCheckIncomeMarketMutation();
  const data = market.data;
  const rows = data ? ordered(data.terms, sort) : [];

  return (
    <div className={styles.stack}>
      <Card className={styles.card}>
        <div className={styles.row}>
          <Text variant="subheader-2" className={styles.grow}>
            Рынок удалённых вакансий
          </Text>
          <Button onClick={() => check()} loading={checking.isLoading}>
            Прочитать сейчас
          </Button>
        </div>
        <Text color="secondary">
          Доски вакансий здесь — только данные: какая доля новых вакансий упоминает навык за последние 4 недели и как это изменилось к 4 неделям до того. Сами
          вакансии не хранятся и не показываются. Эти цифры идеи стартапов получают как фон; раз в неделю сводка приходит в Telegram.
        </Text>
        {data && (
          <Text>
            Новых вакансий за 4 недели: {data.jobsNow} (до этого — {data.jobsBefore})
            {data.worldwideShare !== null ? `; открыты для любой страны — ${pct(data.worldwideShare)}` : ''}.
            {!data.hasTrend && ' Динамики пока нет: нужно по 20 вакансий в обоих окнах — она появится через несколько недель чтения.'}
          </Text>
        )}
        {data && (
          <ul className={styles.plainList} aria-label="Доски">
            {data.sources.map((source) => (
              <li key={source.key} className={styles.row}>
                <a href={source.homepage} target="_blank" rel="noreferrer">
                  {source.name}
                </a>
                {source.lastError ? (
                  <Label theme="danger">не читается</Label>
                ) : source.lastOkAt ? (
                  <Label theme="success">{`ок · ${source.items}`}</Label>
                ) : (
                  <Label>ещё не читалась</Label>
                )}
                {source.lastError && <Text color="danger">{source.lastError}</Text>}
              </li>
            ))}
          </ul>
        )}
        {checking.data && (
          <Text color="secondary">
            Прочитано: {checking.data.map((r) => (r.ok ? `${r.key} — ${r.seen}, новых ${r.added}` : `${r.key} — ошибка`)).join('; ')}
          </Text>
        )}
        {checking.error && <Alert theme="danger" message={describeApiError(checking.error)} />}
      </Card>

      <SegmentedRadioGroup value={sort} onUpdate={(value) => setSort(value as Sort)} options={SORTS} />

      {market.isLoading && <Skeleton style={{ height: 120 }} />}
      {market.error && <Alert theme="danger" message={describeApiError(market.error)} />}
      {data && rows.length === 0 && <Text color="secondary">Здесь пока пусто.</Text>}
      {rows.length > 0 && (
        <Card className={styles.card}>
          <ul className={styles.plainList} aria-label="Навыки">
            {rows.map((term) => (
              <li key={term.key} className={styles.row}>
                <Text className={styles.grow}>
                  {term.label}
                  {term.inProfile && ' ★'}
                </Text>
                <Text>{`${pct(term.shareNow)} · ${term.countNow}`}</Text>
                {term.change !== null ? (
                  <Label theme={term.change > 0.005 ? 'success' : term.change < -0.005 ? 'danger' : 'normal'}>{points(term.change)}</Label>
                ) : (
                  <Label>без динамики</Label>
                )}
              </li>
            ))}
          </ul>
          <Text color="secondary">★ — есть в вашем профиле.</Text>
        </Card>
      )}
    </div>
  );
}
