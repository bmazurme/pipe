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

        return json({ id: 1, model: 'sonnet', title: null, createdAt: '2026-12-11T00:00:00Z', updatedAt: '2026-12-11T00:00:00Z' });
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

describe('ChatPage — a chat pinned to Fusion 360', () => {
  it('offers the Fusion checkbox for a Claude model, and sends requiredCapability when it is ticked', async () => {
    const user = userEvent.setup();

    renderPage();
    await screen.findByText('Chat');
    await user.click(screen.getByLabelText('Fusion 360'));
    await user.type(screen.getByPlaceholderText('Напишите сообщение…'), 'привет{Enter}');

    await waitFor(() => expect(posted).toEqual({ model: 'sonnet', requiredCapability: 'fusion' }));
  });

  it('hides the checkbox once a non-Claude model is picked, and does not send the capability then', async () => {
    const user = userEvent.setup();

    renderPage();
    await screen.findByText('Chat');
    expect(screen.getByLabelText('Fusion 360')).toBeTruthy();

    await user.click(screen.getByText('Claude Sonnet'));
    await user.click(await screen.findByText('GPT'));

    expect(screen.queryByLabelText('Fusion 360')).toBeNull();
  });

  it('is gone once an existing chat is open (it only applies to a new one)', async () => {
    const user = userEvent.setup();
    const CHAT = { id: 1, model: 'sonnet', title: 'Старый чат', createdAt: '2026-12-11T00:00:00Z', updatedAt: '2026-12-11T00:00:00Z' };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const path = new URL(request.url).pathname.replace('/api/v1', '');

        if (path === '/chat/chats') return json([CHAT]);

        return json([]);
      }),
    );

    renderPage();

    const historyButtonEl = document.querySelector('[data-qa="header-action-history"]');
    if (!historyButtonEl) throw new Error('history button not found');
    await user.click(historyButtonEl);
    await user.click(await screen.findByText(CHAT.title));

    expect(screen.queryByLabelText('Fusion 360')).toBeNull();
  });
});
