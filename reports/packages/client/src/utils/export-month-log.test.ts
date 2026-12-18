import { afterEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import type { TimesheetMonthLogType } from '@reports/shared';

import { exportMonthLog, monthDayRows, monthLogFileName, neutralise, ruDate } from './export-month-log';

const entry = (date: string, reference: string, hours: number, over: object = {}) => ({ date, kind: 'Issue' as const, reference, title: `Задача ${reference}`, url: `https://gitlab.example.com/${reference}`, hours, summaries: [], ...over });

const LOG: TimesheetMonthLogType = {
  year: 2026,
  month: 12,
  totalHours: 11.5,
  entries: [entry('2026-12-01', 'g/p#1', 6), entry('2026-12-01', 'g/p#2', 2, { summaries: ['тесты'] }), entry('2026-12-03', 'g/p#1', 3.5)],
};

const UNDERTIME = { days: [{ date: '2026-12-01', expected: 8, logged: 8, deficit: 0, past: true }, { date: '2026-12-02', expected: 8, logged: 0, deficit: 8, past: true }, { date: '2026-12-03', expected: 8, logged: 3.5, deficit: 4.5, past: true }, { date: '2026-12-05', expected: 0, logged: 0, deficit: 0, past: false }] };

describe('monthDayRows', () => {
  it('lists every day of the calendar with the norm, what was logged and the difference', () => {
    expect(monthDayRows(LOG, UNDERTIME)).toEqual([
      { date: '2026-12-01', expected: 8, logged: 8, difference: 0 },
      { date: '2026-12-02', expected: 8, logged: 0, difference: -8 },
      { date: '2026-12-03', expected: 8, logged: 3.5, difference: -4.5 },
      { date: '2026-12-05', expected: 0, logged: 0, difference: 0 },
    ]);
  });

  it('works from the entries alone when there is no calendar (no norm, no difference)', () => {
    expect(monthDayRows(LOG)).toEqual([
      { date: '2026-12-01', expected: null, logged: 8, difference: null },
      { date: '2026-12-03', expected: null, logged: 3.5, difference: null },
    ]);
  });

  it('adds a day with entries that the calendar does not know, and rounds quarter-hour sums', () => {
    const rows = monthDayRows({ ...LOG, entries: [entry('2026-12-09', 'g/p#3', 0.1 + 0.2)] }, UNDERTIME);

    expect(rows.find((row) => row.date === '2026-12-09')).toEqual({ date: '2026-12-09', expected: null, logged: 0.3, difference: null });
  });
});

describe('small helpers', () => {
  it('keeps a title from starting a formula', () => {
    expect(neutralise('=HYPERLINK("x")')).toBe(`'=HYPERLINK("x")`);
    expect(neutralise('+1')).toBe("'+1");
    expect(neutralise('@x')).toBe("'@x");
    expect(neutralise('Обычное название')).toBe('Обычное название');
    expect(neutralise('')).toBe('');
  });

  it('names the file by month and writes the date the Russian way', () => {
    expect(monthLogFileName({ year: 2026, month: 3 })).toBe('Списанное время 2026-03.xlsx');
    expect(ruDate('2026-12-02')).toBe('02.12.2026');
  });
});

describe('exportMonthLog', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function written(log: TimesheetMonthLogType, undertime?: typeof UNDERTIME) {
    let bytes: unknown;
    const click = vi.fn();
    const link = { href: '', download: '', click } as unknown as HTMLAnchorElement;

    vi.stubGlobal(
      'Blob',
      class {
        constructor(parts: unknown[]) {
          bytes = parts[0];
        }
      },
    );
    vi.spyOn(document, 'createElement').mockReturnValue(link);
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() });

    await exportMonthLog(log, undertime);

    const workbook = new ExcelJS.Workbook();

    await workbook.xlsx.load(bytes as ArrayBuffer);

    return { workbook, link, click };
  }

  it('writes a sheet by day and a sheet of entries, downloads it under the month’s name', async () => {
    const { workbook, link, click } = await written(LOG, UNDERTIME);
    const days = workbook.getWorksheet('По дням')!;
    const records = workbook.getWorksheet('Записи')!;

    expect(link.download).toBe('Списанное время 2026-12.xlsx');
    expect(click).toHaveBeenCalledTimes(1);
    expect(days.getRow(1).values).toEqual([undefined, 'Дата', 'Норма', 'Списано', 'Разница']);
    expect(days.getRow(2).values).toEqual([undefined, '01.12.2026', 8, 8, 0]);
    expect(days.getRow(3).values).toEqual([undefined, '02.12.2026', 8, 0, -8]);
    expect(String((days.getRow(6).getCell(3).value as { formula: string }).formula)).toBe('SUM(C2:C5)');
    expect(records.getRow(1).values).toEqual([undefined, 'Дата', 'Задача', 'Название', 'Часы', 'Комментарий']);
    expect(records.getRow(3).getCell(5).value).toBe('тесты');
    expect(records.getRow(2).getCell(4).value).toBe(6);
    expect(records.getRow(5).getCell(1).value).toBe('Итого');
  });

  it('makes the task a link and stops a title from being read as a formula', async () => {
    const { workbook } = await written({ ...LOG, entries: [entry('2026-12-01', 'g/p#1', 1, { title: '=1+1' })] });
    const records = workbook.getWorksheet('Записи')!;

    expect(records.getRow(2).getCell(2).value).toMatchObject({ text: 'g/p#1', hyperlink: 'https://gitlab.example.com/g/p#1' });
    expect(records.getRow(2).getCell(3).value).toBe("'=1+1");
  });

  it('still writes the file for a month with nothing logged', async () => {
    const { workbook, click } = await written({ ...LOG, entries: [], totalHours: 0 }, UNDERTIME);

    expect(click).toHaveBeenCalled();
    expect(workbook.getWorksheet('Записи')!.rowCount).toBe(1);
  });
});
