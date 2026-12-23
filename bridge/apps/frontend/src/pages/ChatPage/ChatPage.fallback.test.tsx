import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@gravity-ui/uikit';

import { ChatPage } from './ChatPage';
import { store } from '../../store';
import { chatApi, workerApi } from '../../store/api';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

let posted: unknown;

beforeEach(() => {
  posted = undefined;
  store.dispatch(chatApi.util.resetApiState());
  store.dispatch(workerApi.util.resetApiState());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname.replace('/api/v1', '');

      if (path === '/chat/chats' && request.method === 'POST') {
        posted = JSON.parse(await request.clone().text());

        return json({ id: 1, model: 'sonnet', providerCredentialId: null, title: null, createdAt: '2026-10-31T00:00:00Z', updatedAt: '2026-10-31T00:00:00Z' });
      }

      return json([]);
    }),
  );
});

const renderPage = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <MemoryRouter>
          <ChatPage />
        </MemoryRouter>
      </ThemeProvider>
    </Provider>,
  );

describe('ChatPage — spare models', () => {
  it('creates a chat with no chain by default', async () => {
    const user = userEvent.setup();

    renderPage();
    await screen.findByText('Chat');
    await user.type(screen.getByPlaceholderText('Напишите сообщение…'), 'Привет{Enter}');

    await waitFor(() => expect(posted).toEqual({ model: 'sonnet' }));
  });

  it('creates the chat with the spare models in the order they were picked', async () => {
    const user = userEvent.setup();

    renderPage();
    await screen.findByText('Chat');
    await user.click(screen.getByText('Без запасных'));
    await user.click(await screen.findByRole('option', { name: 'Qwen' }));
    await user.click(await screen.findByRole('option', { name: 'DeepSeek' }));
    await user.keyboard('{Escape}');
    await user.type(screen.getByPlaceholderText('Напишите сообщение…'), 'Привет{Enter}');

    await waitFor(() => expect(posted).toEqual({ model: 'sonnet', fallbackModels: ['qwen', 'deepseek'] }));
  });
});
