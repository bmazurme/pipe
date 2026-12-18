import { useState } from 'react';
import { Alert, Button, Text } from '@gravity-ui/uikit';
import type { UndertimeDayType, UndertimeType } from '@reports/shared';

import { useGetUndertimeQuery } from '../../store/api';
import { describeError } from '../../utils/describe-error';

import DraftDialog from './draft-dialog';
import MonthDraftDialog from './month-draft-dialog';
import MonthLogExport from './month-log-export';

import style from './undertime.module.css';

const hoursFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const formatHours = (value: number) => `${hoursFormatter.format(value)} ч`;

const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC' });
const weekLabel = (start: string) => `неделя с ${new Date(`${start}T00:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;

const missedDaysOf = (view: UndertimeType): UndertimeDayType[] => view.days.filter((day) => day.past && day.deficit > 0);

// Time that GitLab has not been told about yet: the days of this month that are over and short of what the calendar expects, the weeks they
// fall in, and, near the end of the month, a reminder with what each remaining day has to carry. The figures come from the day each time
// entry was logged for (GitLab's timelogs), not from the issues' estimates the report above is built from.
function Undertime({ year, month }: { year: string; month: string }) {
  const { data, error, isFetching, refetch } = useGetUndertimeQuery({ year, month });
  const [draftDate, setDraftDate] = useState<string | null>(null);
  const [monthOpen, setMonthOpen] = useState(false);

  if (error) {
    // The report works without this: a failure is said once, quietly, with the way to try again.
    return (
      <section className={style.card} aria-label="Недосписанное время">
        <Text variant="subheader-1">Недосписанное время</Text>
        <Text color="secondary">Не удалось получить списанное время: {describeError(error)}</Text>
        <div>
          <Button size="s" view="outlined" loading={isFetching} onClick={() => void refetch()}>Повторить</Button>
        </div>
      </section>
    );
  }

  if (!data) return null;

  const missed = missedDaysOf(data);

  return (
    <section className={style.card} aria-label="Недосписанное время">
      <div className={style.head}>
        <Text variant="subheader-1">Недосписанное время</Text>
        <Text color="secondary">
          Списано {formatHours(data.logged)} из {formatHours(data.norm)}
          {data.deficit > 0 ? ` · не хватает ${formatHours(data.deficit)}` : ''}
        </Text>
        <MonthLogExport year={year} month={month} undertime={data} />
      </div>

      {data.reminder && (
        <Alert
          theme="warning"
          title="Месяц заканчивается"
          message={`Осталось рабочих дней: ${data.remainingWorkDays}, не хватает ${formatHours(data.deficit)}${data.perDayToCatchUp === null ? '' : ` — по ${formatHours(data.perDayToCatchUp)} в день`}.`}
        />
      )}

      {missed.length === 0 ? (
        <Text color="secondary">{data.deficit > 0 ? 'За прошедшие дни месяца недостачи нет.' : 'Норма месяца выполнена.'}</Text>
      ) : (
        <>
          <div className={style.head}>
            <Text color="secondary">Прошедшие дни, где списано меньше нормы ({missed.length}): {formatHours(data.missed)}</Text>
            {missed.length > 1 && (
              <Button size="s" view="outlined" onClick={() => setMonthOpen(true)}>
                Закрыть месяц
              </Button>
            )}
          </div>
          <ul className={style.list} aria-label="Дни с недосписанным временем">
            {missed.map((day) => (
              <li key={day.date} className={style.item}>
                <span>
                  {dayLabel(day.date)}: {formatHours(day.logged)} из {formatHours(day.expected)}
                </span>
                <Button size="xs" view="flat" aria-label={`Черновик списания: ${dayLabel(day.date)}`} onClick={() => setDraftDate(day.date)}>
                  Черновик
                </Button>
              </li>
            ))}
          </ul>
          {data.weeks.length > 0 && (
            <Text color="secondary" variant="caption-2">
              По неделям: {data.weeks.map((week) => `${weekLabel(week.start)} — ${formatHours(week.deficit)}`).join('; ')}
            </Text>
          )}
        </>
      )}

      {draftDate && <DraftDialog date={draftDate} onClose={() => setDraftDate(null)} />}
      {monthOpen && <MonthDraftDialog year={year} month={month} onClose={() => setMonthOpen(false)} />}
    </section>
  );
}

export default Undertime;
