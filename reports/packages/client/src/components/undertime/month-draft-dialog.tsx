import { useState } from 'react';
import { Alert, Dialog, DialogBody, DialogFooter, DialogHeader, Loader, Text } from '@gravity-ui/uikit';
import type { TimesheetDraftType, TimesheetMonthApplyResultType } from '@reports/shared';

import { useApplyMonthDraftsMutation, useGetMonthDraftsQuery, useUndoTimesheetDraftMutation } from '../../store/api';
import { describeError } from '../../utils/describe-error';

import { dayShort, type DraftRow, formatHours, rowsOf } from './draft-format';
import { DraftRows } from './draft-rows';
import { parseHours } from './parse-hours';
import style from './undertime.module.css';

// The server forgets an entry it cannot take back, and takes up to this many ids a time.
const UNDO_CHUNK = 100;

type DayState = { draft: TimesheetDraftType; rows: DraftRow[] };

function Month({ days, skippedOld, onClose }: { days: TimesheetDraftType[]; skippedOld: number; onClose: () => void }) {
  const [state, setState] = useState<DayState[]>(() => days.map((draft) => ({ draft, rows: rowsOf(draft.items) })));
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<TimesheetMonthApplyResultType | null>(null);
  const [undoneCount, setUndoneCount] = useState<{ taken: number; refused: string[] } | null>(null);
  const [apply, { isLoading, error }] = useApplyMonthDraftsMutation();
  const [undo, { isLoading: undoing, error: undoError }] = useUndoTimesheetDraftMutation();

  const parsedDays = state.map((day) => {
    const chosen = day.rows.filter((row) => row.checked).map((row) => ({ row, hours: parseHours(row.text) }));

    return { day, chosen, total: chosen.reduce((sum, entry) => sum + (entry.hours ?? 0), 0) };
  });
  const withEntries = parsedDays.filter((entry) => entry.chosen.length > 0);
  const invalid = withEntries.some((entry) => entry.chosen.some((item) => item.hours === null));
  const total = withEntries.reduce((sum, entry) => sum + entry.total, 0);
  const entriesCount = withEntries.reduce((sum, entry) => sum + entry.chosen.length, 0);

  const update = (dayIndex: number, index: number, change: Partial<DraftRow>) => {
    setConfirming(false);
    setState((current) => current.map((day, at) => (at === dayIndex ? { ...day, rows: day.rows.map((row, i) => (i === index ? { ...row, ...change } : row)) } : day)));
  };

  const submit = async () => {
    const body = {
      days: withEntries.map((entry) => ({
        date: entry.day.draft.date,
        entries: entry.chosen.map(({ row, hours }) => ({ projectId: row.item.projectId, kind: row.item.kind, iid: row.item.iid, hours: hours as number })),
      })),
    };

    try {
      setResult(await apply(body).unwrap());
    } catch {
      // Shown from `error`; the choice stays as it was so that it can be sent again.
    }
  };

  const takeBack = async (ids: string[]) => {
    const refused: string[] = [];
    let taken = 0;

    try {
      for (let at = 0; at < ids.length; at += UNDO_CHUNK) {
        const answer = await undo({ ids: ids.slice(at, at + UNDO_CHUNK) }).unwrap();

        for (const entry of answer.results) {
          if (entry.ok) taken += 1;
          else refused.push(entry.error ?? 'ошибка');
        }
      }

      setUndoneCount({ taken, refused });
    } catch {
      // Shown from `undoError`; what was taken back before the failure stays taken back, and the rest can be asked again.
      if (taken > 0) setUndoneCount({ taken, refused: [...refused, 'остальное не удалось — повторите отмену'] });
    }
  };

  if (result && undoneCount) {
    return (
      <>
        <DialogBody>
          <div className={style.dialogBody}>
            <Alert
              theme={undoneCount.refused.length === 0 ? 'success' : 'warning'}
              title={undoneCount.refused.length === 0 ? `Списание отменено: записей ${undoneCount.taken}` : `Отменено ${undoneCount.taken}, не получилось: ${undoneCount.refused.length}`}
              message={undoneCount.refused.length === 0 ? 'Времени в GitLab от этого черновика не осталось.' : 'Остальное удалите в GitLab: у задачи → «Time tracking» → запись времени.'}
            />
            {undoneCount.refused.length > 0 && (
              <ul className={style.list} aria-label="Не отменено">
                {[...new Set(undoneCount.refused)].map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </div>
        </DialogBody>
        <DialogFooter textButtonApply="Закрыть" onClickButtonApply={onClose} />
      </>
    );
  }

  if (result) {
    const all = result.days.flatMap((day) => day.results.map((entry) => ({ ...entry, date: day.date })));
    const failed = all.filter((entry) => !entry.ok);
    const logged = all.filter((entry) => entry.ok).reduce((sum, entry) => sum + entry.hours, 0);
    const undoable = all.flatMap((entry) => (entry.ok && entry.timelogId ? [entry.timelogId] : []));

    return (
      <>
        <DialogBody>
          <div className={style.dialogBody}>
            <Alert
              theme={failed.length === 0 ? 'success' : 'warning'}
              title={failed.length === 0 ? `Списано ${formatHours(logged)} за дней: ${result.days.length}` : `Списано ${formatHours(logged)}, не получилось записей: ${failed.length}`}
            />
            {failed.length > 0 && (
              <ul className={style.list} aria-label="Не списано">
                {failed.map((entry) => (
                  <li key={`${entry.date}:${entry.projectId}:${entry.kind}:${entry.iid}`}>
                    {dayShort(entry.date)}: {entry.kind === 'MergeRequest' ? '!' : '#'}
                    {entry.iid} — {entry.error ?? 'ошибка'}
                  </li>
                ))}
              </ul>
            )}
            {undoError ? <Alert theme="danger" title="Не удалось отменить" message={describeError(undoError)} /> : null}
          </div>
        </DialogBody>
        <DialogFooter
          textButtonApply="Закрыть"
          onClickButtonApply={onClose}
          textButtonCancel={undoable.length > 0 ? 'Отменить всё списание' : undefined}
          propsButtonCancel={{ loading: undoing, disabled: undoing }}
          onClickButtonCancel={() => void takeBack(undoable)}
        />
      </>
    );
  }

  return (
    <>
      <DialogBody>
        <div className={style.dialogBody}>
          <Text color="secondary">
            Предложено по дням, где списано меньше нормы: из событий GitLab за каждый день. Ничего не списывается, пока вы не подтвердите. Дни, где предложить нечего, спишите вручную.
            {skippedOld > 0 ? ` Дней старше двух месяцев (${skippedOld}) не предлагаю.` : ''}
          </Text>

          {state.length === 0 && <Alert theme="info" message="Нет дней, за которые можно предложить списание." />}

          {state.map((day, dayIndex) => {
            const parsed = parsedDays[dayIndex];
            const over = parsed.total > day.draft.missing;

            return (
              <section key={day.draft.date} className={style.monthDay} aria-label={`День ${dayShort(day.draft.date)}`}>
                <div className={style.monthDayHead}>
                  <Text variant="subheader-1">{dayShort(day.draft.date)}</Text>
                  <Text color={over ? 'danger' : 'secondary'} variant="caption-2">
                    списано {formatHours(day.draft.logged)} из {formatHours(day.draft.expected)}, не хватает {formatHours(day.draft.missing)}
                    {day.rows.length > 0 ? ` · выбрано ${formatHours(parsed.total)}${over ? ' — больше' : ''}` : ''}
                  </Text>
                </div>
                {day.rows.length === 0 ? (
                  <Text color="secondary" variant="caption-2">
                    Нечего предложить: действий, привязанных к задаче или MR, не нашлось.
                  </Text>
                ) : (
                  <DraftRows rows={day.rows} onChange={(index, change) => update(dayIndex, index, change)} listLabel={`Черновик: ${dayShort(day.draft.date)}`} hoursLabel={`Часы, ${dayShort(day.draft.date)}`} />
                )}
              </section>
            );
          })}

          {entriesCount > 0 && (
            <Text color={invalid ? 'danger' : 'secondary'}>
              {invalid ? 'Часы — от 0,25 до 12, кратно четверти часа.' : `Всего выбрано ${formatHours(total)} на записей: ${entriesCount}, дней: ${withEntries.length}`}
            </Text>
          )}

          {confirming && !invalid && (
            <Alert
              theme="warning"
              title={`Списать ${formatHours(total)} за дней: ${withEntries.length}?`}
              message="Время уйдёт в GitLab и появится в вашем учёте. Сразу после списания его можно отменить из этого окна; потом — только в GitLab."
            />
          )}
          {error ? <Alert theme="danger" title="Не удалось списать" message={describeError(error)} /> : null}
        </div>
      </DialogBody>
      <DialogFooter
        textButtonCancel="Отмена"
        onClickButtonCancel={onClose}
        textButtonApply={confirming ? 'Подтверждаю, списать' : 'Списать выбранное'}
        propsButtonApply={{ disabled: entriesCount === 0 || invalid || isLoading, loading: isLoading }}
        onClickButtonApply={() => (confirming ? void submit() : setConfirming(true))}
      />
    </>
  );
}

// A suggestion for every short day of the month at once. The person goes through the days, edits or drops lines, and confirms once; nothing is written
// before that, and what was written can be taken back from the same window.
function MonthDraftDialog({ year, month, onClose }: { year: string; month: string; onClose: () => void }) {
  const { data, error, isFetching, refetch } = useGetMonthDraftsQuery({ year, month }, { refetchOnMountOrArgChange: true });

  return (
    <Dialog open onClose={onClose} size="l" aria-label="Закрыть месяц: черновики списания">
      <DialogHeader caption="Закрыть месяц: черновики списания" />
      {error ? (
        <>
          <DialogBody>
            <Alert theme="danger" title="Не удалось собрать черновики" message={describeError(error)} />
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
          <div className={style.dialogBody} role="status" aria-label="Собираю черновики">
            <Loader size="m" />
          </div>
        </DialogBody>
      ) : (
        <Month days={data.days} skippedOld={data.skippedOld} onClose={onClose} />
      )}
    </Dialog>
  );
}

export default MonthDraftDialog;
