import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, Toaster, ToasterProvider } from '@gravity-ui/uikit';
import type { SubscriptionIssueType } from '@reports/shared';

const reset = vi.fn();
const getDraft = vi.fn();
const push = vi.fn();
const idle = () => [vi.fn(() => ({ unwrap: async () => ({}) })), { isLoading: false }] as const;

vi.mock('../../../store/api', () => ({
  useGetSubscriptionConfigQuery: () => ({ data: { commentTemplates: [] } }),
  useGetSubscriptionIssueTimeQuery: () => ({ data: undefined }),
  useInitSubscriptionIssueMutation: () => idle(),
  useLazyGetSubscriptionDraftQuery: () => [(...args: unknown[]) => ({ unwrap: async () => getDraft(...args) }), { isFetching: false }],
  usePushSubscriptionIssueMutation: () => [(...args: unknown[]) => ({ unwrap: async () => push(...args) }), { isLoading: false }],
  usePullSubscriptionIssueMutation: () => idle(),
  usePublishSubscriptionIssueMutation: () => idle(),
  useResetSubscriptionIssueMutation: () => [(...args: unknown[]) => ({ unwrap: async () => reset(...args) }), { isLoading: false }],
}));

import IssueStepper from './issue-stepper';

const issue = (step: 'init' | 'pushed' | 'pulled' | 'published'): SubscriptionIssueType => ({
  id: '1',
  iid: '6',
  projectId: 173,
  projectName: 'p',
  title: 'Fix it',
  description: 'd',
  webUrl: 'https://x',
  timeEstimate: '',
  state: 'opened',
  status: 'opened',
  tracked: true,
  subscription: { step, branch: 'task/173-6' },
});

const renderStepper = (step: 'init' | 'pushed' | 'pulled' | 'published') =>
  render(
    <ThemeProvider theme="light">
      <ToasterProvider toaster={new Toaster()}>
        <IssueStepper issue={issue(step)} />
      </ToasterProvider>
    </ThemeProvider>,
  );

beforeEach(() => {
  getDraft.mockReset().mockResolvedValue({ issueId: '1', projectId: 173, title: 'Fix it', description: 'git clone https://oauth2:${T}@h/r.git', leaks: [] });
  push.mockReset().mockResolvedValue({});
  reset.mockReset().mockResolvedValue({ state: { step: 'init' }, stashed: true });
});

describe('IssueStepper: reset progress', () => {
  it('offers the reset only once the result has been received', () => {
    for (const step of ['init', 'pushed'] as const) {
      const { unmount } = renderStepper(step);

      expect(screen.queryByRole('button', { name: /Сбросить прогресс/ })).toBeNull();
      unmount();
    }
    for (const step of ['pulled', 'published'] as const) {
      const { unmount } = renderStepper(step);

      expect(screen.getByRole('button', { name: /Сбросить прогресс/ })).toBeInTheDocument();
      unmount();
    }
  });

  it('asks first, and by default puts the files of the result aside (in git stash), not deleting them', async () => {
    const user = userEvent.setup();
    renderStepper('pulled');

    await user.click(screen.getByRole('button', { name: /Сбросить прогресс/ }));
    const dialog = await screen.findByRole('dialog');

    expect(dialog).toHaveTextContent('вернётся на шаг init');
    expect(dialog).toHaveTextContent('git stash pop');
    expect(reset).not.toHaveBeenCalled();

    await user.click(await screen.findByRole('button', { name: 'Сбросить' }));

    await waitFor(() => expect(reset).toHaveBeenCalledWith({ projectId: 173, iid: '6', discardFiles: true }));
  });

  it('can leave the files in the working tree', async () => {
    const user = userEvent.setup();
    renderStepper('pulled');

    await user.click(screen.getByRole('button', { name: /Сбросить прогресс/ }));
    await user.click(await screen.findByRole('checkbox', { name: /Убрать полученные файлы/ }));
    await user.click(await screen.findByRole('button', { name: 'Сбросить' }));

    await waitFor(() => expect(reset).toHaveBeenCalledWith({ projectId: 173, iid: '6', discardFiles: false }));
  });

  it('says that a comment already published to GitLab stays there', async () => {
    const user = userEvent.setup();
    renderStepper('published');

    await user.click(screen.getByRole('button', { name: /Сбросить прогресс/ }));

    expect(await screen.findByRole('dialog')).toHaveTextContent('останется там');
  });

  it('does not send anything when the person cancels', async () => {
    const user = userEvent.setup();
    renderStepper('pulled');

    await user.click(screen.getByRole('button', { name: /Сбросить прогресс/ }));
    await user.click(await screen.findByRole('button', { name: 'Отмена' }));

    expect(reset).not.toHaveBeenCalled();
  });
});

describe('IssueStepper: push stopped by the leak check', () => {
  const STOP =
    'leakScanStrict: found 1 key(s) in the parcel — push aborted: ci/scripts/update-versions.sh:14 — пароль в адресе (https://oauth2:***@). ' +
    'If it is a false alarm (a variable, an example), push again with «Всё равно отправить»; if it is a real value, add it to the dictionary (Purge) so it is replaced.';

  const openReview = async () => {
    const user = userEvent.setup();
    renderStepper('init');
    await user.click(screen.getByRole('button', { name: /^Отправить/ }));
    await screen.findByRole('button', { name: /Подтвердить и отправить/ });

    return user;
  };

  it('shows what was found in the panel (not a toast) and offers «Всё равно отправить»; the second press sends with the confirmation', async () => {
    push.mockRejectedValueOnce(new Error(STOP));
    const user = await openReview();

    await user.click(screen.getByRole('button', { name: /Подтвердить и отправить/ }));

    expect(await screen.findByText(/ci\/scripts\/update-versions\.sh:14 — пароль в адресе/)).toBeInTheDocument();
    expect(push.mock.calls[0][0].payload.confirmLeaks).toBeUndefined();

    await user.click(screen.getByRole('button', { name: /Всё равно отправить/ }));

    await waitFor(() => expect(push).toHaveBeenCalledTimes(2));
    expect(push.mock.calls[1][0].payload.confirmLeaks).toBe(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Всё равно отправить/ })).toBeNull());
  });

  it('forgets the confirmation when the text is edited: what was confirmed is only what was looked at', async () => {
    push.mockRejectedValueOnce(new Error(STOP));
    const user = await openReview();

    await user.click(screen.getByRole('button', { name: /Подтвердить и отправить/ }));
    await screen.findByRole('button', { name: /Всё равно отправить/ });

    await user.type(screen.getByRole('textbox', { name: '' }), ' ');

    expect(screen.queryByRole('button', { name: /Всё равно отправить/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Подтвердить и отправить/ })).toBeInTheDocument();
  });

  it('an ordinary failure stays a toast and does not offer the override', async () => {
    push.mockRejectedValueOnce(new Error('Сначала выполните init — ветка ещё не создана'));
    const user = await openReview();

    await user.click(screen.getByRole('button', { name: /Подтвердить и отправить/ }));

    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: /Всё равно отправить/ })).toBeNull();
    expect(screen.queryByText(/проверка на утечки что-то нашла/)).toBeNull();
    expect(screen.getByRole('button', { name: /Подтвердить и отправить/ })).toBeInTheDocument();
  });
});
