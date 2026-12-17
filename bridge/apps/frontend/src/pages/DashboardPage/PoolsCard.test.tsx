import { render, screen } from '@testing-library/react';
import { ThemeProvider } from '@gravity-ui/uikit';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { store } from '../../store';
import { boardsApi } from '../../store/api';
import { PoolsCard } from './PoolsCard';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const renderCard = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <PoolsCard />
      </ThemeProvider>
    </Provider>,
  );

const pool = (over: object) => ({ id: 'p', title: 'Воркеры', purpose: 'x', status: 'ok', total: 2, usable: 2, members: [], fix: 'добавьте воркер', ...over });

beforeEach(() => store.dispatch(boardsApi.util.resetApiState()));
afterEach(() => vi.unstubAllGlobals());

describe('PoolsCard', () => {
  it('says every pool has a spare when each has two usable members, and hides pools that are not used', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ verdict: 'ok', checkedAt: 'now', pools: [pool({}), pool({ id: 'k', title: 'Ключи Qwen', status: 'unused', total: 0, usable: 0 })] })),
    );
    renderCard();

    expect(await screen.findByText('у каждого пула есть запасной вариант')).toBeTruthy();
    expect(screen.getByText('Воркеры')).toBeTruthy();
    expect(screen.getByText('годных 2 из 2')).toBeTruthy();
    expect(screen.queryByText('Ключи Qwen')).toBeNull();
    expect(screen.queryByText(/Что сделать/)).toBeNull();
  });

  it('shows the members of a pool with one option, why the others do not count, and how to add one', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          verdict: 'warn',
          checkedAt: 'now',
          pools: [pool({ status: 'single', usable: 1, total: 2, members: [{ name: 'vm', usable: true }, { name: 'white', usable: false, note: 'не выходит на связь' }] })],
        }),
      ),
    );
    renderCard();

    expect(await screen.findByText('есть пулы с одним вариантом')).toBeTruthy();
    expect(screen.getByText('один вариант')).toBeTruthy();
    expect(screen.getByText('white — не годится (не выходит на связь)')).toBeTruthy();
    expect(screen.getByText('Что сделать: добавьте воркер')).toBeTruthy();
  });

  it('flags an empty pool', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ verdict: 'bad', checkedAt: 'now', pools: [pool({ status: 'empty', usable: 0, total: 0 })] })));
    renderCard();

    expect(await screen.findByText('есть пустой пул')).toBeTruthy();
    expect(screen.getByText('пусто')).toBeTruthy();
  });

  it('says it could not load, quietly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'boom' }, 500)));
    renderCard();

    expect(await screen.findByText('Не удалось загрузить')).toBeTruthy();
  });
});
