import type { TimesheetMonthLogType, UndertimeType } from '@reports/shared';

export type MonthDayRow = { date: string; expected: number | null; logged: number; difference: number | null };

const round2 = (value: number) => Math.round(value * 100) / 100;

const pad = (value: number) => String(value).padStart(2, '0');

// Every day of the month that has something to say — logged time or a norm — with what the calendar expected that day (when the undertime view is known)
// and the difference. The days come from the calendar when it is there, else from the entries alone.
export function monthDayRows(log: TimesheetMonthLogType, undertime?: Pick<UndertimeType, 'days'> | null): MonthDayRow[] {
  const loggedBy = new Map<string, number>();

  for (const entry of log.entries) loggedBy.set(entry.date, (loggedBy.get(entry.date) ?? 0) + entry.hours);

  const expectedBy = new Map((undertime?.days ?? []).map((day) => [day.date, day.expected]));
  const dates = [...new Set([...expectedBy.keys(), ...loggedBy.keys()])].sort();

  return dates.map((date) => {
    const logged = round2(loggedBy.get(date) ?? 0);
    const expected = expectedBy.has(date) ? (expectedBy.get(date) as number) : null;

    return { date, expected, logged, difference: expected === null ? null : round2(logged - expected) };
  });
}

// The first character that makes a spreadsheet read a cell as a formula; a title from GitLab must not be able to start one.
export const neutralise = (value: string): string => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

export const monthLogFileName = (log: Pick<TimesheetMonthLogType, 'year' | 'month'>) => `Списанное время ${log.year}-${pad(log.month)}.xlsx`;

// «2026-12-02» → «02.12.2026», how the other file of this app writes a month.
export const ruDate = (date: string) => date.split('-').reverse().join('.');

export async function exportMonthLog(log: TimesheetMonthLogType, undertime?: Pick<UndertimeType, 'days'> | null) {
  // Loaded on demand, like the monthly report: exceljs is ~1 MB and only needed when the person exports.
  const { default: ExcelJSRuntime } = await import('exceljs');
  const workbook = new ExcelJSRuntime.Workbook();

  const days = workbook.addWorksheet('По дням');
  const dayRows = monthDayRows(log, undertime);

  days.columns = [{ width: 14 }, { width: 10 }, { width: 10 }, { width: 12 }];
  days.addRow(['Дата', 'Норма', 'Списано', 'Разница']).font = { bold: true };
  dayRows.forEach((row) => days.addRow([ruDate(row.date), row.expected ?? '', row.logged, row.difference ?? '']));

  if (dayRows.length > 0) {
    const last = dayRows.length + 1;
    const total = days.addRow(['Итого', { formula: `SUM(B2:B${last})` }, { formula: `SUM(C2:C${last})` }, { formula: `SUM(D2:D${last})` }]);

    total.font = { bold: true };
  }

  const records = workbook.addWorksheet('Записи');

  records.columns = [{ width: 14 }, { width: 34 }, { width: 60 }, { width: 10 }, { width: 50 }];
  records.addRow(['Дата', 'Задача', 'Название', 'Часы', 'Комментарий']).font = { bold: true };
  log.entries.forEach((entry) => {
    const row = records.addRow([ruDate(entry.date), neutralise(entry.reference), neutralise(entry.title), round2(entry.hours), neutralise(entry.summaries.join('; '))]);

    // The reference is the link to the issue / merge request.
    if (/^https?:\/\//.test(entry.url)) row.getCell(2).value = { text: neutralise(entry.reference), hyperlink: entry.url };
    row.getCell(3).alignment = { wrapText: true, vertical: 'top' };
  });

  if (log.entries.length > 0) {
    const total = records.addRow(['Итого', '', '', { formula: `SUM(D2:D${log.entries.length + 1})` }]);

    total.font = { bold: true };
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = monthLogFileName(log);
  link.click();
  URL.revokeObjectURL(url);
}
