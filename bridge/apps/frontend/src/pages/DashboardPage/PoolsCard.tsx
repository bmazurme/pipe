import { BranchesRight } from '@gravity-ui/icons';
import { Card, Label, Skeleton, Text } from '@gravity-ui/uikit';

import { getErrorMessage, type PoolView, useGetPoolsQuery } from '../../store/api';
import { SectionHeader } from '../../widgets/SectionHeader';
import dashboardStyles from './DashboardPage.module.css';
import styles from './PoolsCard.module.css';

const POLL_MS = 60_000;

const VERDICT_THEME = { ok: 'success', warn: 'warning', bad: 'danger' } as const;
const VERDICT_LABEL = { ok: 'у каждого пула есть запасной вариант', warn: 'есть пулы с одним вариантом', bad: 'есть пустой пул' } as const;

const STATUS_THEME: Record<PoolView['status'], 'success' | 'warning' | 'danger' | 'unknown' | 'normal'> = {
  ok: 'success',
  single: 'warning',
  empty: 'danger',
  unknown: 'unknown',
  unused: 'normal',
};
const STATUS_LABEL: Record<PoolView['status'], string> = {
  ok: 'ок',
  single: 'один вариант',
  empty: 'пусто',
  unknown: 'не удалось прочитать',
  unused: 'не используется',
};

// The owner's first standing requirement as a table: for every external dependency bridge knows about, how many interchangeable options exist and how
// many can take work now. A pool down to one member is a defect (Telegram says so once a week, an empty pool once a day).
export function PoolsCard() {
  const { data, isLoading, isError, error } = useGetPoolsQuery(undefined, { pollingInterval: POLL_MS, skipPollingIfUnfocused: true });

  return (
    <Card id="tile-pools" view="outlined" className={dashboardStyles.card}>
      <SectionHeader title="Пулы: запасной вариант" icon={BranchesRight} />
      {isLoading ? (
        <Skeleton className={dashboardStyles.statusSkeleton} />
      ) : isError || !data || !Array.isArray(data.pools) ? (
        <div className={dashboardStyles.row}>
          <Label theme="danger">Не удалось загрузить</Label>
          <Text color="secondary" variant="caption-2">
            {getErrorMessage(error, 'Ошибка запроса')}
          </Text>
        </div>
      ) : (
        <div className={styles.block}>
          <div className={styles.head}>
            <Label theme={VERDICT_THEME[data.verdict]} size="m">
              {VERDICT_LABEL[data.verdict]}
            </Label>
            <Text color="secondary" variant="caption-2">
              нужно минимум два годных варианта в каждом пуле
            </Text>
          </div>
          {data.pools
            .filter((pool) => pool.status !== 'unused')
            .map((pool) => (
              <div key={pool.id} className={styles.pool}>
                <div className={styles.line}>
                  <Text variant="body-1">{pool.title}</Text>
                  <Label theme={STATUS_THEME[pool.status]} size="s">
                    {STATUS_LABEL[pool.status]}
                  </Label>
                  <Text color="secondary" variant="caption-2">
                    годных {pool.usable} из {pool.total}
                  </Text>
                </div>
                {(pool.status === 'single' || pool.status === 'empty') && (
                  <>
                    <ul className={styles.members}>
                      {pool.members.map((member) => (
                        <li key={member.name}>
                          <Text color={member.usable ? 'primary' : 'secondary'} variant="caption-2">
                            {member.name}
                            {member.usable ? '' : ` — не годится${member.note ? ` (${member.note})` : ''}`}
                          </Text>
                        </li>
                      ))}
                    </ul>
                    <Text color="secondary" variant="caption-2">
                      Что сделать: {pool.fix}
                    </Text>
                  </>
                )}
              </div>
            ))}
        </div>
      )}
    </Card>
  );
}
