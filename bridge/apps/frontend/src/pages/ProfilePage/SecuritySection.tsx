import { useState } from 'react';
import { ShieldCheck } from '@gravity-ui/icons';
import { Alert, Button, Card, Label, SegmentedRadioGroup, Select, Skeleton, Text } from '@gravity-ui/uikit';

import { formatRelativeTime } from '../../shared/lib/formatRelativeTime';
import { describeApiError, type SecuritySeverity, useGetSecuritySummaryQuery, useListSecurityEventsQuery } from '../../store/api';
import { useIsNonOwner } from '../../store/hooks';
import { EmptyState } from '../../widgets/EmptyState';
import { OwnerOnlyNotice } from '../../widgets/OwnerOnly';
import { SectionHeader } from '../../widgets/SectionHeader';
import styles from './ProfilePage.module.css';
import { deviceName, KIND_OPTIONS, kindLabel, PERIODS, SEVERITY_LABEL, SEVERITY_THEME } from './securityFacts';

const SEVERITY_OPTIONS = [
  { value: 'all', content: 'Любая важность' },
  { value: 'alert', content: 'Тревоги' },
  { value: 'notice', content: 'Заметные' },
  { value: 'info', content: 'Обычные' },
];

// S10: who got in, which keys exist and were used, which dangerous actions were taken — one place, kept a year, with an alarm on what looks wrong.
export function SecuritySection() {
  const [days, setDays] = useState(30);
  const [kind, setKind] = useState('all');
  const [severity, setSeverity] = useState<SecuritySeverity | 'all'>('all');
  const isNonOwner = useIsNonOwner();

  const { data: summary, isLoading: isSummaryLoading, isError: isSummaryError, error: summaryError, refetch: refetchSummary } = useGetSecuritySummaryQuery(days, { skip: isNonOwner });
  const {
    data: events,
    isLoading: isListLoading,
    isError: isListError,
    error: listError,
    refetch: refetchList,
  } = useListSecurityEventsQuery({ days, limit: 100, ...(kind !== 'all' ? { kind } : {}), ...(severity !== 'all' ? { severity } : {}) }, { skip: isNonOwner });

  if (isNonOwner) {
    return (
      <Card view="outlined" className={styles.card}>
        <OwnerOnlyNotice />
      </Card>
    );
  }

  return (
    <Card view="outlined" className={styles.card}>
      <div className={styles.form}>
        <SectionHeader title="Журнал безопасности" />
        <Text color="secondary" variant="body-2">
          Входы (в том числе с нового устройства), ключи — выдача, замена, отзыв, использование с нового адреса и попытки с недействительным, опасные действия за вторым фактором и сам
          второй фактор. О тревожном вы узнаёте в Telegram сразу: аварийный ключ, выключенный или заблокированный второй фактор, всплеск отклонённых входов, новое устройство. Без значений секретов и
          токенов; хранится год.
        </Text>

        <SegmentedRadioGroup value={String(days)} onUpdate={(value) => setDays(Number(value))} size="m" aria-label="Период">
          {PERIODS.map((period) => (
            <SegmentedRadioGroup.Option key={period.value} value={period.value}>
              {period.content}
            </SegmentedRadioGroup.Option>
          ))}
        </SegmentedRadioGroup>

        {isSummaryLoading ? (
          <Skeleton className={styles.logsSkeleton} />
        ) : isSummaryError ? (
          <Alert
            theme="danger"
            message={`Не удалось загрузить сводку — ${describeApiError(summaryError)}`}
            actions={<Button view="outlined" size="m" onClick={() => void refetchSummary()}>Повторить</Button>}
          />
        ) : summary ? (
          <div className={styles.statGrid}>
            <div className={styles.stat}>
              <Text variant="header-1">{summary.bySeverity.alert ?? 0}</Text>
              <Text variant="caption-2" color="secondary">
                тревог{summary.lastAlertAt ? ` · последняя ${formatRelativeTime(summary.lastAlertAt)}` : ''}
              </Text>
            </div>
            <div className={styles.stat}>
              <Text variant="header-1">{summary.bySeverity.notice ?? 0}</Text>
              <Text variant="caption-2" color="secondary">заметных событий</Text>
            </div>
            <div className={styles.stat}>
              <Text variant="header-1">{summary.total}</Text>
              <Text variant="caption-2" color="secondary">событий всего</Text>
            </div>
          </div>
        ) : null}

        <div className={styles.logFilters}>
          <Select value={[kind]} onUpdate={([value]) => setKind(value)} options={KIND_OPTIONS} size="m" aria-label="Что случилось" />
          <Select value={[severity]} onUpdate={([value]) => setSeverity(value as SecuritySeverity | 'all')} options={SEVERITY_OPTIONS} size="m" aria-label="Важность" />
        </div>

        {isListLoading ? (
          <Skeleton className={styles.logsSkeleton} />
        ) : isListError ? (
          <Alert
            theme="danger"
            message={`Не удалось загрузить события — ${describeApiError(listError)}`}
            actions={<Button view="outlined" size="m" onClick={() => void refetchList()}>Повторить</Button>}
          />
        ) : !events || events.length === 0 ? (
          <EmptyState icon={ShieldCheck} title="Событий нет" description="За выбранный период ничего не записано." />
        ) : (
          <ul className={styles.logList}>
            {events.map((event) => (
              <li key={event.id} className={styles.logEntry}>
                <Label theme={SEVERITY_THEME[event.severity]} size="xs">
                  {SEVERITY_LABEL[event.severity]}
                </Label>
                <div className={styles.logEntryMain}>
                  <Text variant="body-2">
                    {kindLabel(event.kind)}
                    {event.subject ? ` — ${event.subject}` : ''}
                  </Text>
                  <Text variant="caption-2" color="secondary">
                    {[event.detail, event.ip ? `адрес ${event.ip}` : null, event.userAgent ? deviceName(event.userAgent) : null, formatRelativeTime(event.createdAt), event.notified ? 'в Telegram' : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
