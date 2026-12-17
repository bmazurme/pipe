import { Alert, Text } from '@gravity-ui/uikit';

import { useGetImproveCostQuery } from '../../store/api';
import styles from './QualityTab.module.css';

const percent = (value: number) => `${Math.round(value * 100)} %`;
const usd = (value: number) => `$${value.toFixed(value < 10 ? 2 : 0)}`;

const KIND_LABELS: Record<string, string> = {
  issue: 'Задачи',
  analysis: 'Анализ',
  repair: 'Починка CI',
};

// What the runs cost, and — the number the rest of this tab cannot show — how much of it was spent on runs that ended with nothing (failed, no
// changes, cancelled). The figure is the one the model's own CLI reports: an API-price equivalent, not necessarily what a subscription was charged.
export function CostSection({ days }: { days: number }) {
  const { data } = useGetImproveCostQuery(days);

  // Nothing priced in the period (only local models, or no runs) — nothing to add up; a failed answer is not worth a red box here.
  if (!Array.isArray(data?.byModel) || !Array.isArray(data.byKind) || data.priced === 0) return null;

  const trend = data.previousWeekUsd > 0 ? data.lastWeekUsd / data.previousWeekUsd : null;

  return (
    <div className={styles.block} data-testid="cost-section">
      <Text variant="subheader-1">Расход на запуски</Text>
      <Text color="secondary" variant="caption-2">
        {usd(data.totalUsd)} за период по {data.priced} из {data.runs} запусков (у остальных расход не сообщён — локальные модели или запуск не дошёл до worker). Это эквивалент цены API, а не обязательно списание с подписки.
      </Text>
      {data.wastedShare !== null && data.wastedUsd > 0 && (
        <Alert
          theme={data.wastedShare >= 0.3 ? 'warning' : 'info'}
          message={`Впустую: ${usd(data.wastedUsd)} (${percent(data.wastedShare)}) ушло на запуски, которые закончились ничем — ошибка, «без изменений» или отмена.`}
        />
      )}
      <Text variant="body-2" data-testid="cost-weeks">
        Последние 7 дней: {usd(data.lastWeekUsd)}
        {trend === null ? '' : `, прошлые 7 — ${usd(data.previousWeekUsd)} (${trend >= 1 ? '+' : '−'}${Math.abs(Math.round((trend - 1) * 100))} %)`}
      </Text>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Модель</th>
              <th scope="col">запусков</th>
              <th scope="col">всего</th>
              <th scope="col">в среднем</th>
              <th scope="col">впустую</th>
            </tr>
          </thead>
          <tbody>
            {data.byModel.map((row) => (
              <tr key={row.model}>
                <th scope="row">{row.model}</th>
                <td>{row.runs}</td>
                <td>{row.priced > 0 ? usd(row.usd) : '—'}</td>
                <td>{row.avgUsd === null ? '—' : usd(row.avgUsd)}</td>
                <td>{row.wastedUsd > 0 ? usd(row.wastedUsd) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Text color="secondary" variant="caption-2" data-testid="cost-kinds">
        По видам: {data.byKind.map((row) => `${KIND_LABELS[row.kind] ?? row.kind} — ${usd(row.usd)}`).join(', ')}.
      </Text>
      {data.wastedByCause.length > 0 && (
        <Text color="secondary" variant="caption-2" data-testid="cost-causes">
          Впустую по причинам: {data.wastedByCause.map((row) => `${row.label} — ${usd(row.usd)} (${row.runs})`).join('; ')}.
        </Text>
      )}
      {data.priciest.length > 0 && (
        <Text color="secondary" variant="caption-2" data-testid="cost-priciest">
          Самые дорогие: {data.priciest.map((row) => `#${row.runId}${row.issueNumber === null ? '' : ` (задача #${row.issueNumber})`}, ${row.model} — ${usd(row.usd)}`).join('; ')}.
        </Text>
      )}
    </div>
  );
}
