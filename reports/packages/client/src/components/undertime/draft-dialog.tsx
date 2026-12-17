import { useState } from 'react';
import { Alert, Checkbox, Dialog, DialogBody, DialogFooter, DialogHeader, Loader, Text, TextInput } from '@gravity-ui/uikit';
import type { TimesheetApplyResultType, TimesheetDraftItemType, TimesheetDraftType } from '@reports/shared';

import { useApplyTimesheetDraftMutation, useGetTimesheetDraftQuery } from '../../store/api';
import { describeError } from '../../utils/describe-error';

import { parseHours } from './parse-hours';
import style from './undertime.module.css';

const hoursFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const formatHours = (value: number) => `${hoursFormatter.format(value)} ч`;
const dayTitle = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'long', timeZone: 'UTC' });
const itemKey = (item: Pick<TimesheetDraftItemType, 'projectId' | 'kind' | 'iid'>) => `${item.projectId}:${item.kind}:${item.iid}`;
const itemName = (item: TimesheetDraftItemType) => `${item.kind === 'MergeRequest' ? '!' : '#'}${item.iid}${item.title ? ` ${item.title}` : ''}`;

type Row = { item: TimesheetDraftItemType; checked: boolean; text: string };

function Draft({ draft, onClose }: { draft: TimesheetDraftType; onClose: () => void }) {
  const [rows, setRows] = useState<Row[]>(() => draft.items.map((item) => ({ item, checked: true, text: String(item.hours).replace('.', ',') })));
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<TimesheetApplyResultType | null>(null);
  const [apply, { isLoading, error }] = useApplyTimesheetDraftMutation();

  const chosen = rows.filter((row) => row.checked);
  const parsed = chosen.map((row) => ({ row, hours: parseHours(row.text) }));
  const invalid = parsed.some((entry) => entry.hours === null);
  const total = parsed.reduce((sum, entry) => sum + (entry.hours ?? 0), 0);
  const over = total > draft.missing;
  const update = (index: number, change: Partial<Row>) => {
    setConfirming(false);
    setRows((current) => current.map((row, at) => (at === index ? { ...row, ...change } : row)));
  };

  const submit = async () => {
    const entries = parsed.map(({ row, hours }) => ({ projectId: row.item.projectId, kind: row.item.kind, iid: row.item.iid, hours: hours as number }));

    try {
      setResult(await apply({ date: draft.date, entries }).unwrap());
    } catch {
      // Shown from `error`; the choice stays as it was so that it can be sent again.
    }
  };

  if (result) {
    const failed = result.results.filter((entry) => !entry.ok);
    const logged = result.results.filter((entry) => entry.ok).reduce((sum, entry) => sum + entry.hours, 0);

    return (
      <>
        <DialogBody>
          <div className={style.dialogBody}>
            <Alert
              theme={failed.length === 0 ? 'success' : 'warning'}
              title={failed.length === 0 ? `Списано ${formatHours(logged)}` : `Списано ${formatHours(logged)}, не получилось: ${failed.length}`}
            />
            {failed.length > 0 && (
              <ul className={style.list} aria-label="Не списано">
                {failed.map((entry) => (
                  <li key={`${entry.projectId}:${entry.kind}:${entry.iid}`}>
                    {entry.kind === 'MergeRequest' ? '!' : '#'}
                    {entry.iid}: {entry.error ?? 'ошибка'}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogBody>
        <DialogFooter textButtonApply="Закрыть" onClickButtonApply={onClose} />
      </>
    );
  }

  return (
    <>
      <DialogBody>
        <div className={style.dialogBody}>
          <Text color="secondary">
            В этот день списано {formatHours(draft.logged)} из {formatHours(draft.expected)}, не хватает {formatHours(draft.missing)}. Черновик собран из того, что GitLab знает о ваших действиях за день
            (событий: {draft.activities}). Ничего не списывается, пока вы не подтвердите.
          </Text>

          {rows.length === 0 ? (
            <Alert
              theme="info"
              message={draft.missing === 0 ? 'За этот день всё списано.' : 'Не нашлось действий, которые можно привязать к задаче или MR. Спишите время вручную в GitLab.'}
            />
          ) : (
            <ul className={style.draftList} aria-label="Черновик списания">
              {rows.map((row, index) => (
                <li key={itemKey(row.item)} className={style.draftRow}>
                  <Checkbox checked={row.checked} onUpdate={(checked) => update(index, { checked })} content={itemName(row.item)} />
                  <TextInput
                    size="s"
                    className={style.hours}
                    value={row.text}
                    disabled={!row.checked}
                    onUpdate={(text) => update(index, { text })}
                    validationState={row.checked && parseHours(row.text) === null ? 'invalid' : undefined}
                    controlProps={{ 'aria-label': `Часы: ${itemName(row.item)}`, inputMode: 'decimal' }}
                  />
                  <Text color="secondary" variant="caption-2" className={style.reasons}>
                    {row.item.reasons.join(', ')}
                  </Text>
                </li>
              ))}
            </ul>
          )}

          {rows.length > 0 && (
            <Text color={over || invalid ? 'danger' : 'secondary'}>
              {invalid ? 'Часы — от 0,25 до 12, кратно четверти часа.' : `Выбрано ${formatHours(total)} из ${formatHours(draft.missing)}${over ? ' — больше, чем не хватает' : ''}`}
            </Text>
          )}

          {confirming && !invalid && (
            <Alert
              theme="warning"
              title={`Списать ${formatHours(total)} на задач: ${chosen.length}, за ${dayTitle(draft.date)}?`}
              message="Время уйдёт в GitLab и появится в вашем учёте. Отменить его можно только там."
            />
          )}
          {error ? <Alert theme="danger" title="Не удалось списать" message={describeError(error)} /> : null}
        </div>
      </DialogBody>
      <DialogFooter
        textButtonCancel="Отмена"
        onClickButtonCancel={onClose}
        textButtonApply={confirming ? 'Подтверждаю, списать' : 'Списать выбранное'}
        propsButtonApply={{ disabled: chosen.length === 0 || invalid || isLoading, loading: isLoading }}
        onClickButtonApply={() => (confirming ? void submit() : setConfirming(true))}
      />
    </>
  );
}

// A suggestion of what to log for one day, made from what GitLab knows was done that day. The person edits it and confirms it;
// until the last button nothing is written anywhere.
function DraftDialog({ date, onClose }: { date: string; onClose: () => void }) {
  const { data, error, isFetching, refetch } = useGetTimesheetDraftQuery({ date }, { refetchOnMountOrArgChange: true });

  return (
    <Dialog open onClose={onClose} size="m" aria-label="Черновик списания времени">
      <DialogHeader caption={`Черновик списания: ${dayTitle(date)}`} />
      {error ? (
        <>
          <DialogBody>
            <Alert theme="danger" title="Не удалось собрать черновик" message={describeError(error)} />
          </DialogBody>
          <DialogFooter
            textButtonCancel="Закрыть"
            onClickButtonCancel={onClose}
            textButtonApply="Повторить"
            propsButtonApply={{ loading: isFetching }}
            onClickButtonApply={() => void refetch()}
          />
        </>
      ) : !data || isFetching ? (
        <DialogBody>
          <div className={style.dialogBody} role="status" aria-label="Собираю черновик">
            <Loader size="m" />
          </div>
        </DialogBody>
      ) : (
        <Draft draft={data} onClose={onClose} />
      )}
    </Dialog>
  );
}

export default DraftDialog;
