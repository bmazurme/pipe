import type { TimesheetUndoResultType } from '@reports/shared';

import { type GraphqlCall, realGraphql } from './gitlab-timelogs';

const TIMELOG_DELETE = `mutation ($input: TimelogDeleteInput!) {
  timelogDelete(input: $input) { errors timelog { id } }
}`;

// What this reports instance logged from a draft, and when. Only these can be taken back from here: «undo» is for the mistake just made, not a way to
// delete whatever timelog an id happens to name. A restart forgets them (the person then deletes the entry in GitLab itself), and so does a day.
export const UNDO_TTL_MS = 24 * 60 * 60 * 1000;
export const UNDO_MAX_REMEMBERED = 500;
const made = new Map<string, number>();

const GID = /^gid:\/\/gitlab\/Timelog\/\d+$/;

export function rememberTimelog(id: string, now: number = Date.now()): void {
  if (!GID.test(id)) return;

  for (const [key, at] of made) if (now - at > UNDO_TTL_MS) made.delete(key);
  while (made.size >= UNDO_MAX_REMEMBERED) made.delete(made.keys().next().value as string);
  made.set(id, now);
}

export function forgetTimelogs(): void {
  made.clear();
}

export const MAX_UNDO = 100;

export function parseTimelogIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('Нечего отменять: список пуст');
  if (raw.length > MAX_UNDO) throw new Error(`За раз можно отменить не больше ${MAX_UNDO} записей`);

  const ids = raw.map((id) => {
    if (typeof id !== 'string' || !GID.test(id)) throw new Error('Неверный номер записи времени');

    return id;
  });

  return [...new Set(ids)];
}

// Takes back what a draft logged, entry by entry. One that GitLab refuses (already deleted, no right to) does not stop the rest.
export async function undoTimesheetDraft(
  ids: string[],
  deps: { call?: GraphqlCall; now?: number } = {},
): Promise<TimesheetUndoResultType> {
  const call = deps.call ?? realGraphql;
  const now = deps.now ?? Date.now();
  const results: TimesheetUndoResultType['results'] = [];

  for (const id of ids) {
    const at = made.get(id);

    if (at === undefined || now - at > UNDO_TTL_MS) {
      results.push({ id, ok: false, error: 'Эту запись reports не помнит (прошли сутки или он перезапускался) — удалите её в GitLab' });
      continue;
    }

    try {
      const data = (await call(TIMELOG_DELETE, { input: { id } })) as { timelogDelete?: { errors?: string[] } | null } | undefined;
      const errors = data?.timelogDelete?.errors ?? [];

      if (!data?.timelogDelete) throw new Error('GitLab не ответил на удаление');
      if (errors.length > 0) throw new Error(errors.join('; '));

      made.delete(id);
      results.push({ id, ok: true });
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { results };
}
