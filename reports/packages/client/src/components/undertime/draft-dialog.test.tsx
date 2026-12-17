import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@gravity-ui/uikit';
import type { TimesheetApplyResultType, TimesheetDraftType, TimesheetUndoResultType } from '@reports/shared';

import DraftDialog from './draft-dialog';
import { parseHours } from './parse-hours';

const DRAFT: TimesheetDraftType = {
  date: '2026-12-03',
  expected: 8,
  logged: 2,
  missing: 6,
  activities: 5,
  items: [
    { projectId: 1, kind: 'Issue', iid: 15, title: 'Починить вход', hours: 4, reasons: ['коммитов: 3'] },
    { projectId: 1, kind: 'MergeRequest', iid: 9, title: 'Вход', hours: 2, reasons: ['MR: accepted'] },
  ],
};

let draftResult: { data?: TimesheetDraftType; error?: unknown; isFetching: boolean; refetch: () => void };
const apply = vi.fn();
const undo = vi.fn();
let applyState: { isLoading: boolean; error?: unknown };
let undoState: { isLoading: boolean; error?: unknown };

vi.mock('../../store/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGetTimesheetDraftQuery: () => draftResult,
  useApplyTimesheetDraftMutation: () => [apply, applyState],
  useUndoTimesheetDraftMutation: () => [undo, undoState],
}));

const renderDialog = (onClose = vi.fn()) =>
  render(
    <ThemeProvider theme="light">
      <DraftDialog date="2026-12-03" onClose={onClose} />
    </ThemeProvider>,
  );

const answer = (result: TimesheetApplyResultType) => apply.mockReturnValue({ unwrap: () => Promise.resolve(result) });

beforeEach(() => {
  apply.mockReset();
  undo.mockReset();
  applyState = { isLoading: false };
  undoState = { isLoading: false };
  draftResult = { data: DRAFT, isFetching: false, refetch: vi.fn() };
});

describe('parseHours', () => {
  it('reads a comma or a point, rounds to a quarter, and refuses what is not an amount', () => {
    expect(parseHours('1,5')).toBe(1.5);
    expect(parseHours(' 2.3 ')).toBe(2.25);
    expect(parseHours('0')).toBeNull();
    expect(parseHours('0.1')).toBeNull();
    expect(parseHours('13')).toBeNull();
    expect(parseHours('abc')).toBeNull();
    expect(parseHours('')).toBeNull();
  });
});

describe('DraftDialog', () => {
  it('shows the shortfall and the suggested items with their hours and reasons', () => {
    renderDialog();

    expect(screen.getByText(/списано 2 ч из 8 ч, не хватает 6 ч/)).toBeInTheDocument();
    const rows = within(screen.getByRole('list', { name: 'Черновик списания' })).getAllByRole('listitem');

    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('#15 Починить вход');
    expect(rows[0]).toHaveTextContent('коммитов: 3');
    expect(rows[1]).toHaveTextContent('!9 Вход');
    expect(screen.getByLabelText('Часы: #15 Починить вход')).toHaveValue('4');
    expect(screen.getByText('Выбрано 6 ч из 6 ч')).toBeInTheDocument();
  });

  it('shows a spinner while the draft is being made, and the error with a way to try again', async () => {
    draftResult = { isFetching: true, refetch: vi.fn() };
    const { unmount } = renderDialog();

    expect(screen.getByRole('status', { name: 'Собираю черновик' })).toBeInTheDocument();
    unmount();

    const refetch = vi.fn();

    draftResult = { error: { message: 'GitLab не отвечает' }, isFetching: false, refetch };
    renderDialog();

    expect(screen.getByText(/GitLab не отвечает/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('says so when nothing can be suggested, and offers nothing to log', () => {
    draftResult = { data: { ...DRAFT, items: [], activities: 0 }, isFetching: false, refetch: vi.fn() };
    renderDialog();

    expect(screen.getByText(/Не нашлось действий/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Списать выбранное' })).toBeDisabled();
  });

  it('logs nothing on the first click: it asks to confirm, with the total, and only then sends exactly what is chosen', async () => {
    answer({ date: '2026-12-03', results: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 3.5, ok: true }] });
    renderDialog();

    const hours = screen.getByLabelText('Часы: #15 Починить вход');

    await userEvent.clear(hours);
    await userEvent.type(hours, '3,5');
    await userEvent.click(screen.getByRole('checkbox', { name: '!9 Вход' }));
    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));

    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByText(/Списать 3,5 ч на задач: 1/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));

    expect(apply).toHaveBeenCalledWith({ date: '2026-12-03', entries: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 3.5 }] });
    expect(await screen.findByText('Списано 3,5 ч')).toBeInTheDocument();
  });

  it('takes the confirmation back when the choice changes', async () => {
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
    expect(screen.getByRole('button', { name: 'Подтверждаю, списать' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', { name: '!9 Вход' }));

    expect(screen.getByRole('button', { name: 'Списать выбранное' })).toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();
  });

  it('will not send hours that are not an amount', async () => {
    renderDialog();

    const hours = screen.getByLabelText('Часы: #15 Починить вход');

    await userEvent.clear(hours);
    await userEvent.type(hours, '99');

    expect(screen.getByText(/от 0,25 до 12/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Списать выбранное' })).toBeDisabled();
  });

  it('warns, without forbidding, when more is chosen than the day is short by', async () => {
    renderDialog();

    const hours = screen.getByLabelText('Часы: #15 Починить вход');

    await userEvent.clear(hours);
    await userEvent.type(hours, '6');

    expect(screen.getByText(/Выбрано 8 ч из 6 ч — больше, чем не хватает/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Списать выбранное' })).toBeEnabled();
  });

  it('names the entries GitLab refused, and what did go in', async () => {
    answer({
      date: '2026-12-03',
      results: [
        { projectId: 1, kind: 'Issue', iid: 15, hours: 4, ok: true },
        { projectId: 1, kind: 'MergeRequest', iid: 9, hours: 2, ok: false, error: 'Нет доступа' },
      ],
    });
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
    await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));

    expect(await screen.findByText('Списано 4 ч, не получилось: 1')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Не списано' })).getByText(/!9: Нет доступа/)).toBeInTheDocument();
  });

  it('keeps the choice and shows the error when the request itself failed', async () => {
    apply.mockReturnValue({ unwrap: () => Promise.reject(new Error('сеть')) });
    applyState = { isLoading: false, error: { message: 'Не удалось списать время' } };
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
    await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));

    expect(screen.getByText('Не удалось списать')).toBeInTheDocument();
    expect(screen.getByLabelText('Часы: #15 Починить вход')).toBeInTheDocument();
  });

  describe('taking the logging back', () => {
    const logged: TimesheetApplyResultType = {
      date: '2026-12-03',
      results: [
        { projectId: 1, kind: 'Issue', iid: 15, hours: 4, ok: true, timelogId: 'gid://gitlab/Timelog/1' },
        { projectId: 1, kind: 'MergeRequest', iid: 9, hours: 2, ok: true, timelogId: 'gid://gitlab/Timelog/2' },
        { projectId: 1, kind: 'Issue', iid: 3, hours: 1, ok: false, error: 'нет доступа' },
      ],
    };
    const logAll = async () => {
      answer(logged);
      renderDialog();

      await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
      await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));
      await screen.findByText(/Списано 6 ч/);
    };
    const undoAnswer = (result: TimesheetUndoResultType) => undo.mockReturnValue({ unwrap: () => Promise.resolve(result) });

    it('offers it only when GitLab gave back what to take back, and asks for exactly those entries', async () => {
      await logAll();
      undoAnswer({ results: [{ id: 'gid://gitlab/Timelog/1', ok: true }, { id: 'gid://gitlab/Timelog/2', ok: true }] });

      await userEvent.click(screen.getByRole('button', { name: 'Отменить это списание' }));

      expect(undo).toHaveBeenCalledWith({ ids: ['gid://gitlab/Timelog/1', 'gid://gitlab/Timelog/2'] });
      expect(await screen.findByText('Списание отменено: записей 2')).toBeInTheDocument();
    });

    it('names what could not be taken back, and where to delete it by hand', async () => {
      await logAll();
      undoAnswer({ results: [{ id: 'gid://gitlab/Timelog/1', ok: true }, { id: 'gid://gitlab/Timelog/2', ok: false, error: 'нет прав' }] });

      await userEvent.click(screen.getByRole('button', { name: 'Отменить это списание' }));

      expect(await screen.findByText('Отменено 1, не получилось: 1')).toBeInTheDocument();
      expect(within(screen.getByRole('list', { name: 'Не отменено' })).getByText('нет прав')).toBeInTheDocument();
      expect(screen.getByText(/удалите в GitLab/)).toBeInTheDocument();
    });

    it('stays on the result and shows the error when the request itself failed', async () => {
      undo.mockReturnValue({ unwrap: () => Promise.reject(new Error('сеть')) });
      undoState = { isLoading: false, error: { message: 'Не удалось отменить списание' } };
      await logAll();

      await userEvent.click(screen.getByRole('button', { name: 'Отменить это списание' }));

      expect(undo).toHaveBeenCalled();
      expect(screen.getByText('Не удалось отменить')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Отменить это списание' })).toBeInTheDocument();
    });

    it('offers nothing to take back when no entry went in', async () => {
      answer({ date: '2026-12-03', results: [{ projectId: 1, kind: 'Issue', iid: 15, hours: 4, ok: false, error: 'нет доступа' }] });
      renderDialog();

      await userEvent.click(screen.getByRole('button', { name: 'Списать выбранное' }));
      await userEvent.click(screen.getByRole('button', { name: 'Подтверждаю, списать' }));
      await screen.findByText(/не получилось: 1/);

      expect(screen.queryByRole('button', { name: 'Отменить это списание' })).toBeNull();
    });
  });
});
