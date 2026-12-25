import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import { useAutoRetry } from './useAutoRetry';

const failed = { isError: true, isFetching: false, isSuccess: false };
const ok = { isError: false, isFetching: false, isSuccess: true };

describe('useAutoRetry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('does nothing while the request has not failed', () => {
    const retry = vi.fn();
    const { result } = renderHook(() => useAutoRetry(ok, retry));

    act(() => vi.advanceTimersByTime(60_000));
    expect(retry).not.toHaveBeenCalled();
    expect(result.current.retrying).toBe(false);
  });

  it('tries again after each delay, and says it is still trying until the delays run out', () => {
    const retry = vi.fn();
    const { result, rerender } = renderHook(({ state }) => useAutoRetry(state, retry, [100, 200]), { initialProps: { state: failed } });

    expect(result.current.retrying).toBe(true);
    act(() => vi.advanceTimersByTime(100));
    expect(retry).toHaveBeenCalledTimes(1);

    // the retry failed again (the request was in flight for a moment, then rejected)
    rerender({ state: { ...failed, isFetching: true } });
    rerender({ state: failed });
    expect(result.current.retrying).toBe(true);
    act(() => vi.advanceTimersByTime(199));
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1));
    expect(retry).toHaveBeenCalledTimes(2);

    rerender({ state: { ...failed, isFetching: true } });
    rerender({ state: failed });
    expect(result.current.retrying).toBe(false);
    act(() => vi.advanceTimersByTime(60_000));
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it('does not count a request that is still in flight, and stops when it succeeds', () => {
    const retry = vi.fn();
    const { result, rerender } = renderHook(({ state }) => useAutoRetry(state, retry, [100]), { initialProps: { state: { ...failed, isFetching: true } } });

    act(() => vi.advanceTimersByTime(500));
    expect(retry).not.toHaveBeenCalled();

    rerender({ state: ok });
    act(() => vi.advanceTimersByTime(500));
    expect(retry).not.toHaveBeenCalled();
    expect(result.current.retrying).toBe(false);
  });

  it('starts counting again after a success', () => {
    const retry = vi.fn();
    const { rerender } = renderHook(({ state }) => useAutoRetry(state, retry, [100]), { initialProps: { state: failed } });

    act(() => vi.advanceTimersByTime(100));
    expect(retry).toHaveBeenCalledTimes(1);

    rerender({ state: ok });
    rerender({ state: failed });
    act(() => vi.advanceTimersByTime(100));
    expect(retry).toHaveBeenCalledTimes(2);
  });
});
