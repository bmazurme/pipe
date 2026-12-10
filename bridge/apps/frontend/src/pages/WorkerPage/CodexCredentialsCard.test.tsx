import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { ThemeProvider } from '@gravity-ui/uikit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { store } from '../../store';
import { workerApi } from '../../store/api';
import { CodexCredentialsCard } from './CodexCredentialsCard';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let calls: { method: string; path: string; body: string }[];
let listReply: () => Response;
let createReply: () => Response;

const row = (over: Record<string, unknown> = {}) => ({
  id: 3,
  name: 'личный',
  createdAt: '2026-12-10T00:00:00Z',
  accountEmail: 'me@example.com',
  plan: 'plus',
  leaseUntil: null,
  leaseHolder: null,
  lastUsedAt: null,
  authFailedAt: null,
  authFailedReason: null,
  ...over,
});

const renderCard = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <CodexCredentialsCard />
      </ThemeProvider>
    </Provider>,
  );

beforeEach(() => {
  calls = [];
  store.dispatch(workerApi.util.resetApiState());
  listReply = () => json([row()]);
  createReply = () => json(row({ id: 4 }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname.replace('/api/v1/', '');
      calls.push({ method: request.method, path, body: request.method === 'GET' ? '' : await request.text() });

      if (request.method === 'POST') return createReply();
      if (request.method === 'DELETE') return new Response(null, { status: 204 });
      return listReply();
    }),
  );
});

describe('CodexCredentialsCard', () => {
  it('lists a sign-in with its account and plan, and says it is free', async () => {
    renderCard();

    expect(await screen.findByText('личный')).toBeTruthy();
    expect(screen.getByText(/me@example.com · план plus/)).toBeTruthy();
    expect(screen.getByText('Свободен')).toBeTruthy();
  });

  it('shows what holds a busy sign-in, and flags one that stopped working with the reason', async () => {
    listReply = () =>
      json([
        row({ id: 1, name: 'занятый', leaseUntil: '2099-01-01T00:00:00Z', leaseHolder: 'job 12' }),
        row({ id: 2, name: 'мёртвый', authFailedAt: new Date().toISOString(), authFailedReason: 'refresh token was already used' }),
      ]);
    renderCard();

    expect(await screen.findByText('Занят: job 12')).toBeTruthy();
    expect(screen.getByText(/Вход не работает/)).toBeTruthy();
    expect(screen.getByText(/refresh token was already used — войдите заново/)).toBeTruthy();
  });

  it('says Codex will not run while there is no sign-in', async () => {
    listReply = () => json([]);
    renderCard();

    expect(await screen.findByText(/задачи и чаты на Codex не запустятся/)).toBeTruthy();
  });

  it('uploads a pasted auth.json under a name', async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findByText('личный');

    await user.type(screen.getByRole('textbox', { name: 'Название входа Codex' }), 'второй');
    await user.click(screen.getByRole('textbox', { name: 'auth.json входа Codex' }));
    await user.paste('{"tokens":{"access_token":"a","refresh_token":"r"}}');
    await user.click(screen.getByRole('button', { name: 'Добавить вход' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const post = calls.find((call) => call.method === 'POST')!;
    expect(post.path).toBe('worker/codex-credentials');
    expect(JSON.parse(post.body)).toEqual({ name: 'второй', authJson: '{"tokens":{"access_token":"a","refresh_token":"r"}}' });
  });

  it("shows bridge's reason when the file is not a ChatGPT sign-in", async () => {
    const user = userEvent.setup();
    createReply = () => json({ message: 'в файле нет входа через ChatGPT (tokens.refresh_token)' }, 400);
    renderCard();
    await screen.findByText('личный');

    await user.type(screen.getByRole('textbox', { name: 'Название входа Codex' }), 'x');
    await user.click(screen.getByRole('textbox', { name: 'auth.json входа Codex' }));
    await user.paste('{}');
    await user.click(screen.getByRole('button', { name: 'Добавить вход' }));

    expect(await screen.findByText(/в файле нет входа через ChatGPT/)).toBeTruthy();
  });
});
