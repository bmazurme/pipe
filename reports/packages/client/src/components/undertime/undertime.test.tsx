import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@gravity-ui/uikit';
import type { UndertimeType } from '@reports/shared';

import Undertime from './undertime';

const day = (date: string, expected: number, logged: number, past = true) => ({ date, expected, logged, deficit: Math.max(expected - logged, 0), past });

const VIEW: UndertimeType = {
  year: 2026,
  month: 12,
  norm: 184,
  logged: 90,
  deficit: 94,
  missed: 10,
  missedDays: ['2026-12-02', '2026-12-03'],
  weeks: [{ start: '2026-11-30', expected: 40, logged: 30, deficit: 10 }],
  remainingWorkDays: 20,
  perDayToCatchUp: 4.7,
  reminder: false,
  days: [day('2026-12-01', 8, 8), day('2026-12-02', 8, 6), day('2026-12-03', 8, 0), day('2026-12-04', 8, 0, false)],
};

let result: { data?: UndertimeType; error?: unknown; isFetching: boolean; refetch: () => void };
const query = vi.fn((arg: { year: string; month: string }) => {
  void arg;
  return result;
});

const monthQuery = vi.fn((arg: { year: string; month: string }) => {
  void arg;
  return { data: undefined, isFetching: true, refetch: vi.fn() };
});

const draftQuery = vi.fn((arg: { date: string }) => {
  void arg;
  return { data: undefined, isFetching: true, refetch: vi.fn() };
});

vi.mock('../../store/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGetUndertimeQuery: (arg: { year: string; month: string }) => query(arg),
  useGetTimesheetDraftQuery: (arg: { date: string }) => draftQuery(arg),
  useApplyTimesheetDraftMutation: () => [vi.fn(), { isLoading: false }],
  useGetMonthDraftsQuery: (arg: { year: string; month: string }) => monthQuery(arg),
  useLazyGetMonthLogQuery: () => [vi.fn(), { isFetching: false }],
}));

const renderCard = () =>
  render(
    <ThemeProvider theme="light">
      <Undertime year="2026" month="12" />
    </ThemeProvider>,
  );

beforeEach(() => {
  query.mockClear();
  draftQuery.mockClear();
  monthQuery.mockClear();
  result = { data: VIEW, isFetching: false, refetch: vi.fn() };
});

describe('Undertime', () => {
  it('asks for the month shown on the page', () => {
    renderCard();

    expect(query).toHaveBeenCalledWith({ year: '2026', month: '12' });
  });

  it('shows what is logged against the norm, the days that are over and short, and the weeks', () => {
    renderCard();

    expect(screen.getByText(/Списано 90 ч из 184 ч · не хватает 94 ч/)).toBeInTheDocument();

    const list = screen.getByRole('list', { name: 'Дни с недосписанным временем' });
    const items = within(list).getAllByRole('listitem');

    expect(items).toHaveLength(2); // today (the 4th) is not over yet, the 1st is complete
    expect(items[0]).toHaveTextContent('6 ч из 8 ч');
    expect(items[1]).toHaveTextContent('0 ч из 8 ч');
    expect(screen.getByText(/неделя с 30 нояб\. — 10 ч/)).toBeInTheDocument();
  });

  it('offers a draft for each missed day, and opens it for that day only when asked', async () => {
    renderCard();

    expect(draftQuery).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /Черновик списания: .*3/ }));

    expect(draftQuery).toHaveBeenCalledWith({ date: '2026-12-03' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('offers to close the whole month when more than one day is short, and opens it for this month only when asked', async () => {
    renderCard();

    expect(monthQuery).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть месяц' }));

    expect(monthQuery).toHaveBeenCalledWith({ year: '2026', month: '12' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('does not offer it when only one day is short', () => {
    result = { ...result, data: { ...VIEW, days: [day('2026-12-02', 8, 6)] } };
    renderCard();

    expect(screen.queryByRole('button', { name: 'Закрыть месяц' })).toBeNull();
  });

  it('reminds near the end of the month with what each remaining day has to carry', () => {
    result = { ...result, data: { ...VIEW, reminder: true, remainingWorkDays: 3, perDayToCatchUp: 31.33 } };
    renderCard();

    expect(screen.getByText('Месяц заканчивается')).toBeInTheDocument();
    expect(screen.getByText(/Осталось рабочих дней: 3, не хватает 94 ч — по 31,33 ч в день/)).toBeInTheDocument();
  });

  it('says the norm is met when nothing is short', () => {
    result = { ...result, data: { ...VIEW, deficit: 0, missed: 0, missedDays: [], weeks: [], days: [day('2026-12-01', 8, 8)] } };
    renderCard();

    expect(screen.getByText('Норма месяца выполнена.')).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('says quietly that the figures are unavailable, and offers to try again', async () => {
    const refetch = vi.fn();

    result = { error: { message: 'Этот GitLab не отдаёт списанное время по дням (нужна версия 15.3 и новее).' }, isFetching: false, refetch };
    renderCard();

    expect(screen.getByText(/Не удалось получить списанное время: Этот GitLab/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('renders nothing while the first answer has not come', () => {
    result = { isFetching: true, refetch: vi.fn() };
    const { container } = renderCard();

    expect(container).toBeEmptyDOMElement();
  });
});
