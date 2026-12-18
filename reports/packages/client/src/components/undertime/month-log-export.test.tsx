import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@gravity-ui/uikit';
import type { TimesheetMonthLogType, UndertimeType } from '@reports/shared';

import MonthLogExport from './month-log-export';

const load = vi.fn();
const exportMonthLog = vi.fn();

vi.mock('../../store/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLazyGetMonthLogQuery: () => [load, { isFetching: false }],
}));
vi.mock('../../utils/export-month-log', () => ({ exportMonthLog: (...args: unknown[]) => exportMonthLog(...args) }));

const LOG: TimesheetMonthLogType = { year: 2026, month: 12, entries: [], totalHours: 0 };
const VIEW = { year: 2026, month: 12, days: [] } as unknown as UndertimeType;

const renderButton = () =>
  render(
    <ThemeProvider theme="light">
      <MonthLogExport year="2026" month="12" undertime={VIEW} />
    </ThemeProvider>,
  );

beforeEach(() => {
  load.mockReset();
  exportMonthLog.mockReset();
});

describe('MonthLogExport', () => {
  it('asks the server for the month, then writes the file from the answer and the norm', async () => {
    load.mockReturnValue({ unwrap: () => Promise.resolve(LOG) });
    exportMonthLog.mockResolvedValue(undefined);
    renderButton();

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить месяц' }));

    await waitFor(() => expect(exportMonthLog).toHaveBeenCalledWith(LOG, VIEW));
    expect(load).toHaveBeenCalledWith({ year: '2026', month: '12' });
    expect(screen.queryByText('Выгрузка не удалась')).toBeNull();
  });

  it('says what went wrong when GitLab cannot be read, and writes nothing', async () => {
    load.mockReturnValue({ unwrap: () => Promise.reject({ message: 'Интеграция с GitLab не настроена' }) });
    renderButton();

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить месяц' }));

    expect(await screen.findByText('Выгрузка не удалась')).toBeTruthy();
    expect(screen.getByText('Интеграция с GitLab не настроена')).toBeTruthy();
    expect(exportMonthLog).not.toHaveBeenCalled();
  });

  it('says so when the file could not be made', async () => {
    load.mockReturnValue({ unwrap: () => Promise.resolve(LOG) });
    exportMonthLog.mockRejectedValue(new Error('нет места'));
    renderButton();

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить месяц' }));

    expect(await screen.findByText('нет места')).toBeTruthy();
  });
});
