import { Alert, Label, Skeleton, Text } from '@gravity-ui/uikit';

import { formatDateTime } from '../../shared/lib/formatRelativeTime';
import { describeApiError, useGetVectorBacktestQuery } from '../../store/api';
import { horizonTitle, percent, VERDICT_LABEL, VERDICT_THEME } from './vectorLabels';
import styles from './VectorPage.module.css';

// The forecast of about 90 days ago put next to the latest one. A comparison, not a score of accuracy: a first place that changed may mean the profile grew.
export function BacktestTab() {
  const report = useGetVectorBacktestQuery();

  if (report.isLoading) return <Skeleton style={{ height: 120 }} />;

  if (report.error || !report.data) {
    return <Alert theme="danger" view="filled" title="Не удалось загрузить сверку" message={describeApiError(report.error)} />;
  }

  const data = report.data;

  if (!data.ready) {
    return (
      <div className={styles.stack}>
        <Alert theme="info" view="filled" title="Сверка пока невозможна" message={data.reason ?? 'Нет данных.'} />
        <Text variant="body-1" color="secondary">
          Сверка появляется, когда есть два прогноза с разницей от 60 дней; раз в квартал она приходит и в Telegram.
        </Text>
      </div>
    );
  }

  return (
    <div className={styles.stack}>
      <Text variant="body-1">
        Тогда {data.thenAt ? formatDateTime(data.thenAt) : '—'} → сейчас {data.nowAt ? formatDateTime(data.nowAt) : '—'} ({data.days} дн.)
      </Text>
      {data.horizons.map((check) => (
        <div key={check.horizon} className={styles.card}>
          <div className={styles.head}>
            <Text variant="subheader-2">{horizonTitle(check.horizon)}</Text>
            <Text>тогда первым стояло «{check.directionName}»</Text>
            <Label theme={VERDICT_THEME[check.verdict] ?? 'normal'} size="s">
              {VERDICT_LABEL[check.verdict] ?? check.verdict}
            </Label>
          </div>
          <Text variant="body-1" color="secondary">
            Подгонка тогда {percent(check.thenFit)}
            {check.thenProbability !== null ? `, оценка модели ${percent(check.thenProbability)}` : ''}
            {check.nowFit !== null ? `; сейчас ${percent(check.nowFit)}` : ''}
            {check.verdict !== 'held' && check.topNowName ? `; первое сейчас — «${check.topNowName}»` : ''}
          </Text>
          {check.gaps.length > 0 && (
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Пробел, названный тогда</th>
                  <th>Было</th>
                  <th>Нужно</th>
                  <th>Сейчас</th>
                </tr>
              </thead>
              <tbody>
                {check.gaps.map((gap) => (
                  <tr key={gap.skillId}>
                    <td>{gap.name}</td>
                    <td>{gap.then}</td>
                    <td>{gap.need}</td>
                    <td>
                      {gap.now === null ? 'нет данных' : gap.now}
                      {gap.closed ? ' ✅' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
      <Text variant="body-1">
        {data.sprints.items === 0
          ? 'Спринтов за это время не было.'
          : `Спринты за это время: сделано ${data.sprints.done} из ${data.sprints.items}${data.sprints.onGaps > 0 ? `; по пробелам первых мест — ${data.sprints.doneOnGaps} из ${data.sprints.onGaps}` : ''}.`}
      </Text>
      <Text variant="body-1" color="secondary">
        Это сверка, а не оценка точности: первое место могло смениться потому, что вырос ваш профиль или изменился рынок. Смотрите на закрытые пробелы и на то, помогали ли спринты.
      </Text>
    </div>
  );
}
