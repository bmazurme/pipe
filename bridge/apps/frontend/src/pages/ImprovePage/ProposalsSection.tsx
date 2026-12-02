import { useState } from 'react';
import { Alert, Select, Text } from '@gravity-ui/uikit';

import { type DeclineReason, getErrorMessage, type ProposalCategoryFigures, useGetImproveProposalsQuery, useSetImproveCloseReasonMutation } from '../../store/api';
import { CATEGORY_LABEL, DECLINE_REASON_LABEL, reasonsText } from './improveLabels';
import styles from './QualityTab.module.css';

const percent = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)} %`);
const REASONS = Object.keys(DECLINE_REASON_LABEL) as DeclineReason[];
const NO_REASON = '';

const categoryName = (category: string) => (CATEGORY_LABEL as Record<string, string>)[category] ?? category;

function ByCategory({ rows }: { rows: ProposalCategoryFigures[] }) {
  return (
    <div className={styles.scroll}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Направление</th>
            <th scope="col">предложено</th>
            <th scope="col">принято</th>
            <th scope="col">отклонено</th>
            <th scope="col" title="Из решённых (принятые и отклонённые): какую долю вы берёте">
              берёте
            </th>
            <th scope="col">ждут</th>
            <th scope="col">почему отклоняете</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.category}>
              <th scope="row">{categoryName(row.category)}</th>
              <td>{row.made}</td>
              <td>{row.accepted}</td>
              <td>{row.declined}</td>
              <td>{percent(row.acceptedRate)}</td>
              <td>{row.pending}</td>
              <td>{reasonsText(row.declinedByReason) || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// A5: what the owner takes and turns down, and one click to say why a pull request was closed without a merge. The reasons go into the next analysis
// (it is told what was «too small» or «wrong») and, once a week, into a message in Telegram.
export function ProposalsSection({ days }: { days: number }) {
  const { data } = useGetImproveProposalsQuery(days);
  const [setReason, { error }] = useSetImproveCloseReasonMutation();
  const [saving, setSaving] = useState<number | null>(null);

  // A failed or odd answer is not worth a red box on a page that is about something else.
  if (!data?.proposals || !data.closed) return null;

  const { proposals, closed } = data;

  if (proposals.made === 0 && closed.total === 0) return null;

  const choose = async (prNumber: number, value: string) => {
    setSaving(prNumber);

    try {
      await setReason({ prNumber, reason: value === NO_REASON ? null : (value as DeclineReason) }).unwrap();
    } catch {
      // shown below, from the mutation's own error
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className={styles.block} data-testid="proposals-section">
      <Text variant="subheader-1">Что вы принимаете из предложений</Text>
      {proposals.made > 0 && (
        <>
          <Text color="secondary" variant="caption-2">
            Предложений за период: {proposals.made}; приняли {proposals.accepted}, отклонили {proposals.declined}, ждут решения {proposals.pending}
            {proposals.acceptedRate === null ? '' : `. Из решённых вы берёте ${percent(proposals.acceptedRate)}`}.
          </Text>
          <ByCategory rows={proposals.byCategory} />
        </>
      )}

      {closed.total > 0 && (
        <>
          <Text variant="subheader-1">Закрыто без слияния: {closed.total}</Text>
          <Text color="secondary" variant="caption-2">
            Причину назвали у {closed.withReason}
            {closed.withReason > 0 ? `: ${reasonsText(closed.byReason)}` : ''}. Выберите причину — анализ учтёт её, чтобы не предлагать то же.
          </Text>
          {error && <Alert theme="danger" message={getErrorMessage(error, 'Не удалось сохранить причину')} />}
          <div className={styles.scroll}>
            <table className={styles.table}>
              <tbody>
                {closed.recent.map((pr) => (
                  <tr key={pr.prNumber}>
                    <th scope="row">#{pr.prNumber}</th>
                    <td style={{ textAlign: 'left', whiteSpace: 'normal' }}>{pr.title}</td>
                    <td>
                      <Select
                        size="s"
                        width={150}
                        disabled={saving === pr.prNumber}
                        value={[pr.reason ?? NO_REASON]}
                        options={[{ value: NO_REASON, content: 'причина не названа' }, ...REASONS.map((reason) => ({ value: reason, content: DECLINE_REASON_LABEL[reason] }))]}
                        onUpdate={(value) => void choose(pr.prNumber, value[0] ?? NO_REASON)}
                        aria-label={`Почему закрыт PR #${pr.prNumber}`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
