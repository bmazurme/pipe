import { useCallback, useEffect, useRef } from 'react';

import { useGetVectorOverviewQuery } from '../../store/api';

// The server rebuilds the profile in the background after a change; the page asks again after these delays so the calculated values appear without a reload.
const SETTLE_AFTER_MS = [2_000, 8_000];

/** Returns a function that refetches the overview shortly, and again a little later; pending refetches are dropped when the component goes away. */
export function useSettledRefetch(): () => void {
  const { refetch } = useGetVectorOverviewQuery();
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout);
    },
    [],
  );

  return useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = SETTLE_AFTER_MS.map((delay) => setTimeout(() => void refetch(), delay));
  }, [refetch]);
}
