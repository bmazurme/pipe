import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@gravity-ui/uikit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NewJobForm } from './NewJobForm';
import { store } from '../../store';
import { contextApi, storageApi, workerApi } from '../../store/api';

type Sent = { path: string; body: unknown };
let sent: Sent[];
let providerKeys: unknown[];

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  sent = [];
  providerKeys = [];
  store.dispatch(contextApi.util.resetApiState());
  store.dispatch(workerApi.util.resetApiState());
  store.dispatch(storageApi.util.resetApiState());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname.replace('/api/v1/', '');

      if (request.method !== 'GET') {
        sent.push({ path, body: await request.json().catch(() => undefined) });

        return json({ id: 50 });
      }
      if (path === 'storage/files' || path === 'storage') return json([{ id: 1, originalName: 'task.subscription.zip', size: 10, createdAt: '2026-10-08T00:00:00Z' }]);
      if (path === 'worker/jobs/history') return json({ count: 0 });
      if (path === 'worker/provider-credentials') return json(providerKeys);

      return json([]);
    }),
  );
  try {
    localStorage.clear();
  } catch {
    // Not available — the form must work without it.
  }
});

const renderForm = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <MemoryRouter>
          <NewJobForm onCreated={() => {}} />
        </MemoryRouter>
      </ThemeProvider>
    </Provider>,
  );

async function pick(user: ReturnType<typeof userEvent.setup>, placeholder: string, option: string) {
  await user.click(await screen.findByText(placeholder));
  await user.click(await screen.findByText(option));
}

const jobBody = () => sent.find((call) => call.path === 'worker/jobs')?.body;

describe('NewJobForm review model', () => {
  it('sends nothing about a check by default (the order stays as it was)', async () => {
    const user = userEvent.setup();
    renderForm();

    await pick(user, 'Посылка', 'task.subscription.zip');
    await pick(user, 'Модель', 'GPT');
    await user.click(screen.getByRole('button', { name: /Запустить/ }));

    await waitFor(() => expect(jobBody()).toBeDefined());
    expect(jobBody()).not.toHaveProperty('reviewModel');
    expect(jobBody()).not.toHaveProperty('reviewMaxRounds');
    expect(screen.queryByText('После проверки')).toBeNull();
  });

  it('sends the chosen reviewer with one redo by default', async () => {
    const user = userEvent.setup();
    renderForm();

    await pick(user, 'Посылка', 'task.subscription.zip');
    await pick(user, 'Модель', 'GPT');
    await pick(user, 'Без проверки', 'DeepSeek');
    await user.click(screen.getByRole('button', { name: /Запустить/ }));

    await waitFor(() => expect(jobBody()).toBeDefined());
    expect(jobBody()).toMatchObject({ model: 'gpt', reviewModel: 'deepseek', reviewMaxRounds: 1 });
    expect(jobBody()).not.toHaveProperty('reviewProviderCredentialId');
  });

  it('lets the owner choose how many redos, including none', async () => {
    const user = userEvent.setup();
    renderForm();

    await pick(user, 'Посылка', 'task.subscription.zip');
    await pick(user, 'Модель', 'GPT');
    await pick(user, 'Без проверки', 'DeepSeek');
    await pick(user, 'Переделать до 1 раза', 'Только проверить, не переделывать');
    await user.click(screen.getByRole('button', { name: /Запустить/ }));

    await waitFor(() => expect(jobBody()).toBeDefined());
    expect(jobBody()).toMatchObject({ reviewModel: 'deepseek', reviewMaxRounds: 0 });
  });

  it('names a reviewer on the owner\'s own server as the model `custom` plus its key', async () => {
    providerKeys = [{ id: 9, provider: 'custom', name: 'Домашний', model: 'qwen3', keyHint: '…abcd', baseUrl: 'http://x', allowedWorkerIds: null }];
    const user = userEvent.setup();
    renderForm();

    await pick(user, 'Посылка', 'task.subscription.zip');
    await pick(user, 'Модель', 'GPT');
    await pick(user, 'Без проверки', 'Домашний · qwen3');
    await user.click(screen.getByRole('button', { name: /Запустить/ }));

    await waitFor(() => expect(jobBody()).toBeDefined());
    expect(jobBody()).toMatchObject({ reviewModel: 'custom', reviewProviderCredentialId: 9, reviewMaxRounds: 1 });
  });

  it('does not offer the model that does the work, nor Codex', async () => {
    const user = userEvent.setup();
    renderForm();

    await pick(user, 'Модель', 'DeepSeek');
    await user.click(await screen.findByText('Без проверки'));

    const deepseek = (await screen.findAllByRole('option', { name: 'DeepSeek' })).at(-1);
    expect(deepseek).toHaveAttribute('aria-disabled', 'true');
    // Codex and GPT (which runs through it) cannot check: their sign-in is leased to one run
    for (const name of ['Codex', 'GPT']) {
      expect(screen.queryAllByRole('option').some((option) => option.textContent?.includes(name) && option.closest('[aria-label="Модель для проверки"]'))).toBe(false);
    }
  });

  it('drops a reviewer that becomes the model of the work', async () => {
    const user = userEvent.setup();
    renderForm();

    await pick(user, 'Посылка', 'task.subscription.zip');
    await pick(user, 'Модель', 'GPT');
    await pick(user, 'Без проверки', 'DeepSeek');
    await user.click(screen.getAllByText('GPT')[0]);
    await user.click(await screen.findByRole('option', { name: 'DeepSeek' }));
    await user.click(screen.getByRole('button', { name: /Запустить/ }));

    await waitFor(() => expect(jobBody()).toBeDefined());
    expect(jobBody()).toMatchObject({ model: 'deepseek' });
    expect(jobBody()).not.toHaveProperty('reviewModel');
  });
});
