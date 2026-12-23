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

describe('NewJobForm spare models', () => {
  it('sends nothing about spare models by default', async () => {
    const user = userEvent.setup();
    renderForm();

    await pick(user, 'Посылка', 'task.subscription.zip');
    await pick(user, 'Модель', 'GPT');
    await user.click(screen.getByRole('button', { name: /Запустить/ }));

    await waitFor(() => expect(jobBody()).toBeDefined());
    expect(jobBody()).not.toHaveProperty('fallbackModels');
  });

  it('sends the chosen spare models in the order they were chosen', async () => {
    const user = userEvent.setup();
    renderForm();

    await pick(user, 'Посылка', 'task.subscription.zip');
    await pick(user, 'Модель', 'Claude Opus');
    await user.click(await screen.findByText('Без запасных'));
    await user.click(await screen.findByRole('option', { name: 'Qwen' }));
    await user.click(await screen.findByRole('option', { name: 'DeepSeek' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: /Запустить/ }));

    await waitFor(() => expect(jobBody()).toBeDefined());
    expect(jobBody()).toMatchObject({ model: 'opus', fallbackModels: ['qwen', 'deepseek'] });
  });

  it('does not offer the model that does the work', async () => {
    const user = userEvent.setup();
    renderForm();

    await pick(user, 'Модель', 'DeepSeek');
    await user.click(await screen.findByText('Без запасных'));

    const deepseek = (await screen.findAllByRole('option', { name: 'DeepSeek' })).at(-1);
    expect(deepseek).toHaveAttribute('aria-disabled', 'true');
  });
});
