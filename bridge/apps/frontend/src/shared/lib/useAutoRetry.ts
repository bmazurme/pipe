import { useEffect, useRef, useState } from 'react';

// A request that failed is tried again by itself a few times, with growing pauses, instead of leaving a red plaque until the person reloads. Made for
// the minute after bridge itself restarts (a release goes out several times a day): the first requests then fail, a few seconds later they succeed.
// `isSuccess` starts the count again; after the last delay the failure stays on the screen as before.
export const AUTO_RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 24_000];

export function useAutoRetry(
  state: { isError: boolean; isFetching: boolean; isSuccess: boolean },
  retry: () => unknown,
  delaysMs: readonly number[] = AUTO_RETRY_DELAYS_MS,
): { retrying: boolean } {
  const [attempt, setAttempt] = useState(0);
  const retryRef = useRef(retry);

  retryRef.current = retry;

  const { isError, isFetching, isSuccess } = state;

  useEffect(() => {
    if (isSuccess) setAttempt(0);
  }, [isSuccess]);

  useEffect(() => {
    if (!isError || isFetching || attempt >= delaysMs.length) return undefined;

    const timer = setTimeout(() => {
      setAttempt((current) => current + 1);
      retryRef.current();
    }, delaysMs[attempt]);

    return () => clearTimeout(timer);
  }, [isError, isFetching, attempt, delaysMs]);

  return { retrying: isError && attempt < delaysMs.length };
}
