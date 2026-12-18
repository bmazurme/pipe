import { Label, Skeleton, Text } from '@gravity-ui/uikit';

import { type RehearsalStatus, useGetDashboardRehearsalQuery } from '../../store/api';
import { daysAgo } from './restoreDrillFacts';
import { rehearsalFacts } from './rehearsalFacts';
import styles from './RestoreDrillRow.module.css';

const POLL_MS = 5 * 60_000;

const THEME: Record<RehearsalStatus, 'success' | 'warning' | 'danger'> = {
  ok: 'success',
  warn: 'warning',
  bad: 'danger',
};

// The weekly rehearsal of the move (infra/failover/rehearse.sh, run from the owner's workstation): would the planned switch be accepted today, is red's
// copy of the secrets current, does it open with the age key. «Refused» is learned here on a Monday, not while the leader is down.
export function FailoverRehearsalRow() {
  const { data, isLoading, isError } = useGetDashboardRehearsalQuery(undefined, { pollingInterval: POLL_MS, skipPollingIfUnfocused: true });

  if (isLoading) return <Skeleton className={styles.block} style={{ height: 40 }} />;
  if (isError || !data || !Array.isArray(data.reasons)) return null;

  const facts = rehearsalFacts(data);

  return (
    <div className={styles.block} data-testid="failover-rehearsal">
      <div className={styles.head}>
        <Label theme={THEME[data.status]}>{data.lastAt ? `переезд репетировали ${daysAgo(data.lastAt)}` : 'переезд не репетировали'}</Label>
        {facts.length > 0 && (
          <Text color="secondary" variant="caption-2">
            {facts.join(' · ')}
          </Text>
        )}
      </div>
      {data.reasons.length > 0 && (
        <div className={styles.reasons}>
          {data.reasons.map((reason) => (
            <Text key={reason} variant="caption-2" color={data.status === 'bad' ? 'danger' : 'warning'}>
              {reason}
            </Text>
          ))}
        </div>
      )}
    </div>
  );
}
