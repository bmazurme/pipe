import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@gravity-ui/uikit';
import type { TimesheetMonthApplyResultType, TimesheetMonthDraftType } from '@reports/shared';

import MonthDraftDialog from './month-draft-dialog';

const day = (date: string, missing: number, items: TimesheetMonthDraftType['days'][number]['items']) => ({ date, expected: 8, logged: 8 - missing, missing, activities: items.length, items });
const item = (iid: number, hours: number) => ({ projectId: 1, kind: 'Issue' as const, iid, title: `Задача ${iid}`, hours, reasons: ['коммитов: 2'] });

const MONTH: TimesheetMonthDraftType = {
  year: 2026,
  month: 12,
  skippedOld: 0,
  days: [day('2026-12-02', 8, [item(15, 8)]), day('2026-12-03', 4, [item(15, 3), item(16, 1)]), day('2026-12-04', 8, [])],
};

let monthResult: { data?: TimesheetMonthDraftType; error?: unknown; isFetching: boolean; refetch: () => void };
const apply = vi.fn();
const undo = vi.fn();
let applyState: { isLoading: boolean; error?: unknown };
let undoState: { isLoading: boolean; error?: unknown };

vi.mock('../../store/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGetMonthDraftsQuery: () => monthResult,
  useApplyMonthDraftsMutation: () => [apply, applyState],
  useUndoTimesheetDraftMutation: () => [undo, undoState],
}));

const renderDialog = (onClose = vi.fn()) =>
  render(
    <ThemeProvider theme="light">
      <MonthDraftDialog year="2026" month="12" onClose={onClose} />
    </ThemeProvider>,
  );

const applied = (result: TimesheetMonthApplyResultType) => apply.mockReturnValue({ unwrap: () => Promise.resolve(result) });
const ok = (iid: number, hours: number, n: number) => ({ projectId: 1, kind: 'Issue' as const, iid, hours, ok: true, timelogId: `gid://gitlab/Timelog/${n}` });

beforeEach(() => {
  apply.mockReset();
  undo.mockReset();
  applyState = { isLoading: false };
  undoState = { isLoading: false };
  monthResult = { data: MONTH, isFetching: false, refetch: vi.fn() };
});

describe('MonthDraftDialog', () => {
  it('shows every short day with its shortfall and its lines, and says plainly when a day has nothing to offer', () => {
    renderDialog();

    const first = screen.getByRole('region', { name: /День .*2/ });

    expect(within(first).getByText(/не хватает 8 ч/)).toBeInTheDocument();
    expect(within(first).getByText('#15 Задача 15')).toBeInTheDocument();
    expect(screen.getAllByRole('region')).toHaveLength(3);
    expect(screen.getByText(/Нечего предложить/)).toBeInTheDocument();
    expect(screen.getByText('Всего выбрано 12 ч на записей: 3, дней: 2')).toBeInTheDocument();
  });

  it('shows a spinner while the drafts are made, and the error with a way to try again', async () => {
    monthResult = { isFetching: true, refetch: vi.fn() };
    const { unmount } = renderDialog();

    expect(screen.getByRole('status', { name: 'Собираю черновики' })).toBeInTheDocument();
    unmount();

    const refetch = vi.fn();

    monthResult = { error: { message: 'GitLab не отвечает' }, isFetching: false, refetch };
    renderDialog();

    expect(screen.getByText(/GitLab не отвечает/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('says so when there is no day to offer, and mentions the days that are too old', () => {
    monthResult = { data: { ...MONTH, days: [], skippedOld: 3 }, isFetching: false, refetch: vi.fn() };
    renderDialog();

    expect(screen.getByText(/Нет дней/)).toBeInTheDocument();
    expect(screen.getByText(/старше двух месяцев \(3\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Списать выбранное' })).toBeDisabled();
  });

  it('logs nothing on the first click: asks to confirm the total, and then sends exactly what is chosen, day by day', async () => {
    applied({ days: [{ date: '2026-12-02', results: [ok(15, 8, 1)] }, { date: '2026-12-03', results: [ok(15, 2, 2)] }] });
    renderDialog();

    const hours = screen.getByLabelText(/Часы, .*3 дек.*: #15 Задача 15/);

    await userEvent.clear(hours);
    await userEvent.type(hours, '2');
    await userEvent.click(screen.getByRole('checkbox', { name: '#16 Задача 16' }));
    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));

    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByText('Списать 10 ч за дней: 2?')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));

    expect(apply).toHaveBeenCalledWith({
      days: [
        { date: '2026-12-02', entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 8 }] },
        { date: '2026-12-03', entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 2 }] },
      ],
    });
    expect(await screen.findByText('Списано 10 ч за дней: 2')).toBeInTheDocument();
  });

  it('takes the confirmation back when the choice changes, and refuses hours that are not an amount', async () => {
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
    await userEvent.click(screen.getByRole('checkbox', { name: '#16 Задача 16' }));
    expect(screen.getByRole('button', { name: 'Списать выбранное' })).toBeInTheDocument();

    const hours = screen.getByLabelText(/Часы, .*2 дек.*: #15 Задача 15/);

    await userEvent.clear(hours);
    await userEvent.type(hours, '99');

    expect(screen.getByText(/от 0,25 до 12/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Списать выбранное' })).toBeDisabled();
    expect(apply).not.toHaveBeenCalled();
  });

  it('names the entries GitLab refused, with the day', async () => {
    applied({ days: [{ date: '2026-12-02', results: [ok(15, 8, 1)] }, { date: '2026-12-03', results: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 3, ok: false, error: 'нет доступа' }, ok(16, 1, 3)] }] });
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
    await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));

    expect(await screen.findByText('Списано 9 ч, не получилось записей: 1')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Не списано' })).getByText(/#15 — нет доступа/)).toBeInTheDocument();
  });

  it('takes the whole logging back with the ids GitLab gave, in chunks the server accepts', async () => {
    const days = Array.from({ length: 25 }, (_, n) => ({ date: `2026-12-${String(n + 1).padStart(2, '0')}`, results: [ok(1, 1, n * 5 + 1), ok(2, 1, n * 5 + 2), ok(3, 1, n * 5 + 3), ok(4, 1, n * 5 + 4), ok(5, 1, n * 5 + 5)] }));

    applied({ days });
    undo.mockImplementation(({ ids }: { ids: string[] }) => ({ unwrap: () => Promise.resolve({ results: ids.map((id) => ({ id, ok: true })) }) }));
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
    await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Отменить всё списание' }));

    expect(undo).toHaveBeenCalledTimes(2);
    expect(undo.mock.calls[0][0].ids).toHaveLength(100);
    expect(undo.mock.calls[1][0].ids).toHaveLength(25);
    expect(await screen.findByText('Списание отменено: записей 125')).toBeInTheDocument();
  });

  it('says what could not be taken back, and where to delete it by hand', async () => {
    applied({ days: [{ date: '2026-12-02', results: [ok(15, 8, 1), ok(16, 1, 2)] }] });
    undo.mockReturnValue({ unwrap: () => Promise.resolve({ results: [{ id: 'gid://gitlab/Timelog/1', ok: true }, { id: 'gid://gitlab/Timelog/2', ok: false, error: 'нет прав' }] }) });
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
    await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Отменить всё списание' }));

    expect(await screen.findByText('Отменено 1, не получилось: 1')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Не отменено' })).getByText('нет прав')).toBeInTheDocument();
    expect(screen.getByText(/удалите в GitLab/)).toBeInTheDocument();
  });

  it('keeps the choice and shows the error when the request itself failed', async () => {
    apply.mockReturnValue({ unwrap: () => Promise.reject(new Error('сеть')) });
    applyState = { isLoading: false, error: { message: 'Не удалось списать время за месяц' } };
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
    await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));

    expect(apply).toHaveBeenCalled();
    expect(screen.getByText('Не удалось списать')).toBeInTheDocument();
    expect(screen.getAllByRole('region')).toHaveLength(3);
  });
});
