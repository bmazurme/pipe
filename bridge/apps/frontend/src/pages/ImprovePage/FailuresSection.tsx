import { Alert, Text } from '@gravity-ui/uikit';

import { type FailureCategoryFigures, useGetImproveFailuresQuery } from '../../store/api';
import styles from './QualityTab.module.css';

const percent = (value: number) => `${Math.round(value * 100)} %`;

function Category({ entry }: { entry: FailureCategoryFigures }) {
  return (
    <div data-testid={`failure-${entry.category}`} style={{ marginBottom: 12 }}>
      <Text variant="body-2">
        {entry.label}: {entry.count} ({percent(entry.share)})
        {entry.lastWeek > 0 ? `, за 7 дней — ${entry.lastWeek}` : ''}
      </Text>
      <div>
        <Text color="secondary" variant="caption-2">
          Что делать: {entry.advice}
        </Text>
      </div>
      {entry.examples.map((example) => (
        <div key={example.runId}>
          <Text color="secondary" variant="caption-2">
            #{example.runId}
            {example.issueNumber === null ? '' : ` (задача #${example.issueNumber})`}, {example.model}, {new Date(example.at).toLocaleDateString('ru-RU')}: {example.error}
          </Text>
        </div>
      ))}
    </div>
  );
}

// Why runs fail, in numbers: every failed run of the period sorted into a cause with what to do about it, the newest examples, and the failure rate
// per model. A cause that repeats within a week is said out loud on top.
export function FailuresSection({ days }: { days: number }) {
  const { data } = useGetImproveFailuresQuery(days);

  // A failed or odd answer is not worth a red box on a page that is about something else; no failures — nothing to explain.
  if (!data?.categories || data.failed === 0) return null;

  return (
    <div className={styles.block} data-testid="failures-section">
      <Text variant="subheader-1">Почему задачи падают</Text>
      <Text color="secondary" variant="caption-2">
        Упало {data.failed} из {data.runs} запусков за период{data.failureRate === null ? '' : ` (${percent(data.failureRate)})`}.
      </Text>
      {data.repeating.map((line) => (
        <Alert key={line} theme="warning" message={line} />
      ))}
      {data.categories.map((entry) => (
        <Category key={entry.category} entry={entry} />
      ))}
      {data.byModel.some((row) => row.failed > 0) && (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Модель</th>
                <th scope="col">запусков</th>
                <th scope="col">упало</th>
                <th scope="col">доля</th>
              </tr>
            </thead>
            <tbody>
              {data.byModel.map((row) => (
                <tr key={row.model}>
                  <th scope="row">{row.model}</th>
                  <td>{row.runs}</td>
                  <td>{row.failed}</td>
                  <td>{percent(row.failureRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
