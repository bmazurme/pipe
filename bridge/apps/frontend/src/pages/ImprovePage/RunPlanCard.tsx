import { useState } from 'react';
import { Alert, Button, Text } from '@gravity-ui/uikit';

import { getErrorMessage, type ImproveRun, useApproveImprovePlanMutation, useRejectImprovePlanMutation } from '../../store/api';
import styles from './RunPlanCard.module.css';

// A13: the plan of a large task, shown for the owner to accept or decline. Nothing is done until «Выполнять по плану»; «Отклонить» ends the run.
export function RunPlanCard({ run }: { run: Pick<ImproveRun, 'id' | 'plan'> }) {
  const [approve, { isLoading: isApproving }] = useApproveImprovePlanMutation();
  const [reject, { isLoading: isRejecting }] = useRejectImprovePlanMutation();
  const [error, setError] = useState<string | null>(null);
  const plan = run.plan;

  if (!plan?.steps || plan.steps.length === 0) return null;

  const answer = async (action: typeof approve) => {
    setError(null);

    try {
      await action(run.id).unwrap();
    } catch (failure) {
      setError(typeof failure === 'string' && failure ? failure : getErrorMessage(failure, 'Не удалось сохранить решение'));
    }
  };

  return (
    <div className={styles.plan} data-testid="run-plan">
      {plan.summary && <Text variant="body-2">{plan.summary}</Text>}
      <ol className={styles.steps}>
        {plan.steps.map((step, index) => (
          <li key={`${index}-${step.title}`}>
            <Text variant="body-2">{step.title}</Text>
            {step.files.length > 0 && (
              <Text variant="caption-2" color="secondary" className={styles.detail}>
                файлы: {step.files.join(', ')}
              </Text>
            )}
            {step.check && (
              <Text variant="caption-2" color="secondary" className={styles.detail}>
                готово, когда: {step.check}
              </Text>
            )}
          </li>
        ))}
      </ol>
      {plan.risks && plan.risks.length > 0 && (
        <div>
          <Text variant="subheader-1">Риски и допущения</Text>
          <ul className={styles.risks}>
            {plan.risks.map((risk) => (
              <li key={risk}>{risk}</li>
            ))}
          </ul>
        </div>
      )}
      {error && <Alert theme="danger" view="filled" message={error} />}
      <div className={styles.actions}>
        <Button view="action" size="s" loading={isApproving} disabled={isRejecting} aria-label={`Выполнять по плану запуск #${run.id}`} onClick={() => void answer(approve)}>
          Выполнять по плану
        </Button>
        <Button view="outlined-danger" size="s" loading={isRejecting} disabled={isApproving} aria-label={`Отклонить план запуска #${run.id}`} onClick={() => void answer(reject)}>
          Отклонить
        </Button>
      </div>
    </div>
  );
}
