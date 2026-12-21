import { Alert, Card, Label, Text } from '@gravity-ui/uikit';
import { Compass } from '@gravity-ui/icons';

import { formatDateTime } from '../../shared/lib/formatRelativeTime';
import type { VectorForecastLine, VectorOverview } from '../../store/api';
import { EmptyState } from '../../widgets/EmptyState';
import { horizonTitle, methodLabel, percent } from './vectorLabels';
import styles from './VectorPage.module.css';

function Line({ line }: { line: VectorForecastLine }) {
  return (
    <Card view="outlined" className={styles.card}>
      <div className={styles.head}>
        <Text variant="subheader-2">
          {line.rank}. {line.interested ? '★ ' : ''}
          {line.directionName}
        </Text>
        <Label theme="info" size="s">
          подходит на {percent(line.fit)}
        </Label>
        <Text variant="body-1" color="secondary">
          замерено {percent(line.coverage)} нужных навыков
        </Text>
      </div>
      <Text variant="body-1">
        {line.demand === null ? 'Спрос не измерен ни одним источником.' : `Спрос ${percent(line.demand)} (${line.sources.join(', ')})`}
        {line.demand !== null && line.momentum !== null && line.momentum !== 0 ? (line.momentum > 0 ? ', растёт' : ', падает') : ''}
      </Text>
      {line.probability !== null && (
        <Text variant="body-1" color="secondary">
          Оценка модели {percent(line.probability)} — это её суждение, а не расчёт ({methodLabel(line.method)}).
        </Text>
      )}
      {line.gaps.length > 0 && (
        <div>
          <Text variant="body-2">Не хватает:</Text>
          <ul className={styles.plainList}>
            {line.gaps.slice(0, 4).map((gap) => (
              <li key={gap.skillId}>
                <Text variant="body-1">
                  {gap.name}: {gap.have} → {gap.need}
                </Text>
              </li>
            ))}
          </ul>
        </div>
      )}
      {line.unknown.length > 0 && (
        <Text variant="body-1" color="secondary">
          Нет данных по: {line.unknown.join(', ')} — бот спросит об этом в интервью.
        </Text>
      )}
      {line.firstStep && <Text variant="body-1">Первый шаг: {line.firstStep}</Text>}
      {(line.assumptions.length > 0 || line.indicators.length > 0) && (
        <details className={styles.details}>
          <summary>Допущения и что проверить через год</summary>
          {line.assumptions.length > 0 && (
            <ul className={styles.evidence}>
              {line.assumptions.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          {line.indicators.length > 0 && (
            <ul className={styles.evidence}>
              {line.indicators.map((item) => (
                <li key={item}>Сигнал: {item}</li>
              ))}
            </ul>
          )}
        </details>
      )}
    </Card>
  );
}

// The forecast per horizon: the best directions for the profile as it is, with the numbers behind each and what is missing.
export function DirectionsTab({ overview }: { overview: VectorOverview }) {
  const { forecast } = overview;

  if (forecast.lines.length === 0) {
    return (
      <EmptyState
        icon={Compass}
        title="Прогноза ещё нет"
        description="Бот соберёт его сам, как только в профиле будет что сравнивать с направлениями. Сразу: /vector_forecast в Telegram."
      />
    );
  }

  const horizons = [...new Set(forecast.lines.map((line) => line.horizon))].sort((a, b) => a - b);

  return (
    <div className={styles.stack}>
      <Alert
        theme="info"
        view="outlined"
        message={`Прогноз от ${forecast.runAt ? formatDateTime(forecast.runAt) : '—'}. Это сценарии, а не предсказание: раз в квартал они сверяются с тем, что случилось (вкладка «Сверка»).`}
      />
      {horizons.map((horizon) => (
        <div key={horizon} className={styles.stack} style={{ paddingTop: 0 }}>
          <Text variant="header-1">{horizonTitle(horizon)}</Text>
          {forecast.lines
            .filter((line) => line.horizon === horizon)
            .sort((a, b) => a.rank - b.rank)
            .map((line) => (
              <Line key={`${line.horizon}-${line.rank}`} line={line} />
            ))}
        </div>
      ))}
    </div>
  );
}
