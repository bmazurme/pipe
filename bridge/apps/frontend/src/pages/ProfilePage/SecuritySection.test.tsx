import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { ThemeProvider } from '@gravity-ui/uikit';

import { SecuritySection } from './SecuritySection';
import { store } from '../../store';
import { logsApi } from '../../store/api';
import { deviceName, kindLabel } from './securityFacts';

const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

const SUMMARY = { days: 30, total: 14, bySeverity: { info: 10, notice: 3, alert: 1 }, byKind: { login: 9, 'login.new_device': 2 }, lastAlertAt: new Date(Date.now() - 3_600_000).toISOString() };

const now = new Date().toISOString();
const EVENTS = [
  { id: 4, createdAt: now, userId: 1, kind: 'login.emergency', severity: 'alert', ip: '198.51.100.9', userAgent: SAFARI, subject: null, detail: null, notified: true },
  { id: 3, createdAt: now, userId: 1, kind: 'key.created', severity: 'info', ip: null, userAgent: null, subject: 'sync на ноуте', detail: 'readonly · 90 дн.', notified: false },
  { id: 2, createdAt: now, userId: null, kind: 'login.denied', severity: 'notice', ip: '203.0.113.5', userAgent: null, subject: 'вход через github', detail: 'not-allowed', notified: false },
  { id: 1, createdAt: now, userId: 1, kind: 'something.new', severity: 'info', ip: null, userAgent: null, subject: null, detail: null, notified: false },
];

const requested: string[] = [];
let failSummary = false;

function renderSection() {
  return render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <SecuritySection />
      </ThemeProvider>
    </Provider>,
  );
}

beforeEach(() => {
  requested.length = 0;
  failSummary = false;
  store.dispatch(logsApi.util.resetApiState());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const url = new URL(request.url);

      requested.push(url.pathname.replace('/api/v1/', '') + url.search);

      if (url.pathname.endsWith('/security/summary')) {
        return failSummary ? new Response(JSON.stringify({ message: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } }) : new Response(JSON.stringify(SUMMARY), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      return new Response(JSON.stringify(EVENTS), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
});

describe('securityFacts', () => {
  it('names the kinds, and an unknown one by itself', () => {
    expect(kindLabel('login.new_device')).toBe('Вход с нового устройства');
    expect(kindLabel('something.new')).toBe('something.new');
  });

  it('recognises a device by its browser and system', () => {
    expect(deviceName(SAFARI)).toBe('Safari · macOS');
    expect(deviceName('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36')).toBe('Chrome · Windows');
    expect(deviceName('node')).toBe('скрипт');
    expect(deviceName(null)).toBe('неизвестное устройство');
  });
});

describe('SecuritySection', () => {
  it('counts the alarms and the notable events, and says when the last alarm was', async () => {
    renderSection();

    expect(await screen.findByText(/тревог · последняя/)).toBeTruthy();
    expect(screen.getByText('14')).toBeTruthy();
    expect(screen.getByText('заметных событий')).toBeTruthy();
  });

  it('lists the events in words — what, about what, from where, whether Telegram was told', async () => {
    renderSection();

    expect(await screen.findByText('Вход по аварийному ключу')).toBeTruthy();
    expect(screen.getByText(/адрес 198\.51\.100\.9 · Safari · macOS · .* · в Telegram/)).toBeTruthy();
    expect(screen.getByText('Ключ создан — sync на ноуте')).toBeTruthy();
    expect(screen.getByText(/readonly · 90 дн\./)).toBeTruthy();
    expect(screen.getByText('Вход отклонён — вход через github')).toBeTruthy();
    expect(screen.getByText('something.new')).toBeTruthy();
    expect(screen.getByText('тревога')).toBeTruthy();
  });

  it('refetches for another period', async () => {
    const user = userEvent.setup();

    renderSection();
    await screen.findByText('Вход по аварийному ключу');
    await user.click(screen.getByText('90 дней'));

    await waitFor(() => expect(requested.some((path) => path === 'security/summary?days=90')).toBe(true));
    expect(requested.some((path) => path.startsWith('security/events?days=90'))).toBe(true);
  });

  it('asks only for what is filtered', async () => {
    renderSection();
    await screen.findByText('Вход по аварийному ключу');

    expect(requested).toContain('security/events?days=30&limit=100');
  });

  it('says so, with a way to retry, when the summary cannot be loaded', async () => {
    failSummary = true;
    renderSection();

    expect(await screen.findByText(/Не удалось загрузить сводку/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeTruthy();
  });
});
