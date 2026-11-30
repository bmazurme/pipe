import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@gravity-ui/uikit';

import type { RowData } from '../../hocs/with-table-sorting';
import ExportDialog from './export-dialog';

// The dialog moves focus into itself as it opens: clicking before that would be lost, so wait for it.
const row = (name: string, time: number, created: string): RowData => ({ id: name, name, status: 'Закрыта', time, created, meta: { sort: true } });

const renderDialog = async (onExport = vi.fn(), onClose = vi.fn(), report: RowData[] = []) => {
  render(
    <ThemeProvider theme="light">
      <ExportDialog open onClose={onClose} onExport={onExport} report={report} />
    </ThemeProvider>,
  );
  await screen.findByRole('dialog');
  await new Promise((resolve) => setTimeout(resolve, 50));
};

describe('ExportDialog', () => {
  it('exports sorted by hours, longest first, when nothing is changed', async () => {
    const onExport = vi.fn();

    await renderDialog(onExport);
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить' }));

    expect(onExport).toHaveBeenCalledWith({ sort: { field: 'time', direction: 'desc' }, identifier: 'number' });
  });

  it('passes the chosen field and order on export', async () => {
    const onExport = vi.fn();

    await renderDialog(onExport);
    await userEvent.click(screen.getAllByRole('combobox')[0]);
    await userEvent.click(await screen.findByRole('option', { name: 'Наименование задачи' }));
    await userEvent.click(screen.getByRole('radio', { name: 'По возрастанию' }));
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить' }));

    expect(onExport).toHaveBeenCalledWith({ sort: { field: 'name', direction: 'asc' }, identifier: 'number' });
  });

  it('offers three ways to start the name, with the number chosen, and exactly one chosen at any time', async () => {
    const onExport = vi.fn();

    await renderDialog(onExport);

    const number = screen.getByRole('radio', { name: /^Номер задачи/ });
    const created = screen.getByRole('radio', { name: /^Дата создания(?! и)/ });
    const both = screen.getByRole('radio', { name: /Дата создания и в скобках номер задачи/ });

    expect(number).toBeChecked();
    expect(created).not.toBeChecked();
    expect(both).not.toBeChecked();

    await userEvent.click(created);
    expect(created).toBeChecked();
    expect(number).not.toBeChecked();

    await userEvent.click(both);
    expect(both).toBeChecked();
    expect(created).not.toBeChecked();

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить' }));

    expect(onExport).toHaveBeenCalledWith({ sort: { field: 'time', direction: 'desc' }, identifier: 'created-number' });
  });

  it('exports with the date alone when that is chosen', async () => {
    const onExport = vi.fn();

    await renderDialog(onExport);
    await userEvent.click(screen.getByRole('radio', { name: /^Дата создания(?! и)/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить' }));

    expect(onExport).toHaveBeenCalledWith({ sort: { field: 'time', direction: 'desc' }, identifier: 'created' });
  });

  it('switches the order with the segmented control and passes it on', async () => {
    const onExport = vi.fn();

    await renderDialog(onExport);

    expect(screen.getByRole('radio', { name: 'По убыванию' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'По возрастанию' }));
    expect(screen.getByRole('radio', { name: 'По убыванию' })).not.toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить' }));

    expect(onExport).toHaveBeenCalledWith({ sort: { field: 'time', direction: 'asc' }, identifier: 'number' });
  });

  it('shows how the first task of the report would look under each way to start the name', async () => {
    await renderDialog(vi.fn(), vi.fn(), [
      row('1029 crm Название.', 2, '20241103090000'),
      row('1030 crm Другая', 5, '20241104100000'),
    ]);

    // the default order is the longest first, so the example is the 5-hour task
    expect(screen.getByText('1030 crm Другая')).toBeInTheDocument();
    expect(screen.getByText('20241104100000 crm Другая')).toBeInTheDocument();
    expect(screen.getByText('20241104100000 (1030) crm Другая')).toBeInTheDocument();
  });

  it('falls back to a sample when the report has nothing to show', async () => {
    await renderDialog();

    expect(screen.getByText('20241103090000 (1029) crm Название задачи')).toBeInTheDocument();
  });

  it('says how many tasks and hours go into the file, counting only tasks with time', async () => {
    await renderDialog(vi.fn(), vi.fn(), [row('1 a', 2.5, '20241103090000'), row('2 b', 1, '20241103090000'), row('3 c', 0, '20241103090000')]);

    expect(screen.getByText('В файл попадёт 2 задачи · 3,5 ч')).toBeInTheDocument();
  });

  it('declines the number word correctly', async () => {
    await renderDialog(vi.fn(), vi.fn(), [row('1 a', 1, '20241103090000')]);
    expect(screen.getByText(/В файл попадёт 1 задача ·/)).toBeInTheDocument();
  });

  it('refuses to export when nothing has time spent', async () => {
    const onExport = vi.fn();

    await renderDialog(onExport, vi.fn(), [row('1 a', 0, '20241103090000')]);

    expect(screen.getByText('Нет задач с затраченным временем — выгружать нечего')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Выгрузить' })).toBeDisabled();
  });

  it('names its two groups for assistive technology', async () => {
    await renderDialog();

    expect(screen.getByRole('radiogroup', { name: 'Начало названия задачи' })).toBeInTheDocument();
    expect(screen.getByText('Сортировка')).toHaveAttribute('id', 'export-sort-title');
  });

  it('does not export on cancel', async () => {
    const onExport = vi.fn();
    const onClose = vi.fn();

    await renderDialog(onExport, onClose);
    await userEvent.click(screen.getByRole('button', { name: 'Отмена' }));

    expect(onClose).toHaveBeenCalled();
    expect(onExport).not.toHaveBeenCalled();
  });
});
