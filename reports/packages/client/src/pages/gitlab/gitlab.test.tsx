import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { ThemeProvider, Toaster, ToasterProvider } from '@gravity-ui/uikit';

import { store, setSettings, initialStateSettings } from '../../store';
import GitlabPage from './index';

const group = { id: 7, name: 'Core', fullPath: 'acme/core' };
const milestone = {
  id: 55,
  title: '2027-03',
  description: 'март',
  startDate: '2027-03-01',
  dueDate: '2027-03-31',
  state: 'active' as const,
  webUrl: '',
};

const closedMilestone = { ...milestone, id: 56, title: '2027-02', description: '', startDate: '2027-02-01', dueDate: '2027-02-28', state: 'closed' as const };

const addYearUnwrap = vi.fn();
const addYear = vi.fn((arg: { groupId: string; year: string }) => {
  void arg;
  return { unwrap: addYearUnwrap };
});
const updateUnwrap = vi.fn().mockResolvedValue({});
const updateMilestone = vi.fn((arg: object) => {
  void arg;
  return { unwrap: updateUnwrap };
});
const createUnwrap = vi.fn().mockResolvedValue({});
const createMilestone = vi.fn((arg: object) => {
  void arg;
  return { unwrap: createUnwrap };
});
let milestonesData = [milestone, closedMilestone];
const milestonesQuery = vi.fn((groupId: string) => {
  void groupId;
  return { data: milestonesData, isFetching: false, refetch: vi.fn() };
});

vi.mock('../../store/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGetGitlabGroupsQuery: () => ({ data: [group], isLoading: false, isFetching: false, refetch: vi.fn() }),
  useGetGitlabMilestonesQuery: (groupId: string, options?: { skip?: boolean }) =>
    options?.skip ? { data: undefined, isFetching: false, refetch: vi.fn() } : milestonesQuery(groupId),
  useAddYearMilestonesMutation: () => [addYear, { isLoading: false }],
  useCreateGitlabMilestoneMutation: () => [createMilestone, { isLoading: false }],
  useUpdateGitlabMilestoneMutation: () => [updateMilestone, { isLoading: false }],
  useSetSettingsMutation: () => [vi.fn(), { isLoading: false }],
  useCheckConnectionMutation: () => [vi.fn(), { isLoading: false }],
}));

const renderPage = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <ToasterProvider toaster={new Toaster()}>
          <GitlabPage />
        </ToasterProvider>
      </ThemeProvider>
    </Provider>,
  );

async function chooseGroup() {
  await userEvent.click(screen.getByRole('combobox', { name: 'Группа' }));
  await userEvent.click(await screen.findByRole('option', { name: 'acme/core' }));
}

describe('GitLab page', () => {
  beforeEach(() => {
    localStorage.clear();
    milestonesData = [milestone, closedMilestone];
    store.dispatch(setSettings({ ...initialStateSettings, gitlabUrl: 'https://gitlab.example.com/api/v4', privateToken: 'x' }));
    addYear.mockClear();
    addYearUnwrap.mockReset();
    updateMilestone.mockClear();
    updateUnwrap.mockClear();
    createMilestone.mockClear();
  });

  it('keeps «Добавить Milestones» off until a group is chosen, and shows no list before that', () => {
    renderPage();

    expect(screen.getByRole('button', { name: /Добавить Milestones/ })).toBeDisabled();
    expect(screen.queryByText('2027-03')).not.toBeInTheDocument();
  });

  it('adds the milestones of the chosen year to the chosen group, and says what came of it', async () => {
    addYearUnwrap.mockResolvedValue({ created: ['2027', '2027-01'], skipped: ['2027-02'], failed: [{ title: '2027-05', reason: 'nope' }] });
    renderPage();

    await chooseGroup();
    await userEvent.click(screen.getByRole('combobox', { name: 'Год' }));
    await userEvent.click(await screen.findByRole('option', { name: '2027' }));
    await userEvent.click(screen.getByRole('button', { name: /Добавить Milestones/ }));

    expect(addYear).toHaveBeenCalledWith({ groupId: '7', year: '2027' });
    expect(await screen.findByText(/acme\/core, 2027: создано 2, уже было 1, не удалось 1/)).toBeInTheDocument();
    expect(screen.getByText(/2027-05: nope/)).toBeInTheDocument();
  });

  it('lists the milestones of the group with their dates', async () => {
    renderPage();

    await chooseGroup();

    const row = (await screen.findByText('2027-03')).closest('tr') as HTMLElement;

    expect(within(row).getByText('01.03.2027')).toBeInTheDocument();
    expect(within(row).getByText('31.03.2027')).toBeInTheDocument();
    expect(within(row).getByText('Активен')).toBeInTheDocument();
    expect(milestonesQuery).toHaveBeenCalledWith('7');
  });

  it('edits a milestone: the form starts with its values and saving sends only the form', async () => {
    renderPage();

    await chooseGroup();
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить milestone 2027-03' }));

    const title = screen.getByLabelText('Название');

    expect(title).toHaveValue('2027-03');
    await userEvent.clear(title);
    await userEvent.type(title, '2027-03-x');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Закрыт' }));
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(updateMilestone).toHaveBeenCalledWith({
      groupId: '7',
      milestoneId: 55,
      changes: { title: '2027-03-x', description: 'март', startDate: '2027-03-01', dueDate: '2027-03-31', state: 'closed' },
    });
  });

  it('creates a new milestone from an empty form, and does not allow one without a title', async () => {
    renderPage();

    await chooseGroup();
    await userEvent.click(await screen.findByRole('button', { name: /Новый milestone/ }));

    const dialog = screen.getByRole('dialog');

    expect(within(dialog).getByRole('button', { name: 'Создать' })).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText('Название'), 'Спринт 1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }));

    expect(createMilestone).toHaveBeenCalledWith({
      groupId: '7',
      milestone: { title: 'Спринт 1', description: '', startDate: null, dueDate: null },
    });
  });

  it('remembers the group between visits', async () => {
    const { unmount } = renderPage();

    await chooseGroup();
    unmount();
    renderPage();

    expect(await screen.findByText('2027-03')).toBeInTheDocument();
  });

  describe('Open / Closed / All', () => {
    it('opens on Open, with the number of milestones in each tab', async () => {
      renderPage();

      await chooseGroup();

      expect(await screen.findByRole('tab', { name: 'Open (1)' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: 'Closed (1)' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'All (2)' })).toBeInTheDocument();
      expect(screen.getByText('2027-03')).toBeInTheDocument();
      expect(screen.queryByText('2027-02')).not.toBeInTheDocument();
    });

    it('shows only the closed ones on Closed, and all of them on All', async () => {
      renderPage();

      await chooseGroup();
      await userEvent.click(await screen.findByRole('tab', { name: 'Closed (1)' }));

      expect(screen.getByText('2027-02')).toBeInTheDocument();
      expect(screen.queryByText('2027-03')).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('tab', { name: 'All (2)' }));

      expect(screen.getByText('2027-02')).toBeInTheDocument();
      expect(screen.getByText('2027-03')).toBeInTheDocument();
    });

    it('says what is missing in the tab, and that the others have some', async () => {
      milestonesData = [milestone];
      renderPage();

      await chooseGroup();
      await userEvent.click(await screen.findByRole('tab', { name: 'Closed (0)' }));

      expect(screen.getByText('Нет закрытых milestones')).toBeInTheDocument();
      expect(screen.getByText('В другой вкладке они есть.')).toBeInTheDocument();
    });

    it('closing a milestone in the edit dialog sends state closed (the list is read again, so it moves to the Closed tab)', async () => {
      renderPage();

      await chooseGroup();
      await userEvent.click(await screen.findByRole('button', { name: 'Изменить milestone 2027-03' }));
      await userEvent.click(screen.getByRole('checkbox', { name: 'Закрыт' }));
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить' }));

      expect(updateMilestone).toHaveBeenCalledWith(expect.objectContaining({ milestoneId: 55, changes: expect.objectContaining({ state: 'closed' }) }));
    });
  });

  describe('closing the selected milestones', () => {
    const second = { ...milestone, id: 57, title: '2027-04', startDate: '2027-04-01', dueDate: '2027-04-30' };
    const closeButton = () => screen.getByRole('button', { name: /^Закрыть выбранные/ });

    beforeEach(() => {
      milestonesData = [milestone, second, closedMilestone];
    });

    it('has the button disabled until something is ticked, and says how many are', async () => {
      renderPage();

      await chooseGroup();
      await screen.findByText('2027-03');

      expect(closeButton()).toBeDisabled();

      await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать milestone 2027-03' }));

      expect(closeButton()).toBeEnabled();
      expect(closeButton()).toHaveTextContent('Закрыть выбранные (1)');

      await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать milestone 2027-03' }));

      expect(closeButton()).toBeDisabled();
    });

    it('does not let a closed milestone be ticked, and «select all» takes only the open ones', async () => {
      renderPage();

      await chooseGroup();
      await userEvent.click(await screen.findByRole('tab', { name: /^All/ }));

      expect(screen.getByRole('checkbox', { name: 'Выбрать milestone 2027-02' })).toBeDisabled();

      await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все открытые' }));

      expect(closeButton()).toHaveTextContent('Закрыть выбранные (2)');
      expect(screen.getByRole('checkbox', { name: 'Выбрать milestone 2027-03' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Выбрать milestone 2027-04' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Выбрать milestone 2027-02' })).not.toBeChecked();

      await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все открытые' }));

      expect(closeButton()).toBeDisabled();
    });

    it('asks, and then closes every ticked milestone', async () => {
      const confirm = vi.fn(() => true);

      vi.stubGlobal('confirm', confirm);
      renderPage();

      await chooseGroup();
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать все открытые' }));
      await userEvent.click(closeButton());

      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('2027-03, 2027-04'));
      expect(updateMilestone).toHaveBeenCalledTimes(2);
      expect(updateMilestone).toHaveBeenCalledWith({ groupId: '7', milestoneId: 55, changes: { state: 'closed' } });
      expect(updateMilestone).toHaveBeenCalledWith({ groupId: '7', milestoneId: 57, changes: { state: 'closed' } });
      // what was closed is no longer ticked
      expect(await screen.findByRole('button', { name: 'Закрыть выбранные' })).toBeDisabled();
    });

    it('closes nothing when the owner says no', async () => {
      vi.stubGlobal('confirm', vi.fn(() => false));
      renderPage();

      await chooseGroup();
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать milestone 2027-03' }));
      await userEvent.click(closeButton());

      expect(updateMilestone).not.toHaveBeenCalled();
      expect(closeButton()).toHaveTextContent('(1)');
    });

    it('goes on after a refusal and keeps the refused one ticked', async () => {
      vi.stubGlobal('confirm', vi.fn(() => true));
      updateUnwrap.mockRejectedValueOnce(new Error('403 Forbidden'));
      renderPage();

      await chooseGroup();
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать все открытые' }));
      await userEvent.click(closeButton());

      expect(updateMilestone).toHaveBeenCalledTimes(2);
      expect(await screen.findByRole('button', { name: 'Закрыть выбранные (1)' })).toBeEnabled();
    });
  });
});
