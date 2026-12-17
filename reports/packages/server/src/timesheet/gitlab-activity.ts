import { gitlabFetch } from '@pipe/protocol';
import type { TimesheetApplyEntryType, TimesheetApplyResultType, TimesheetDraftItemType } from '@reports/shared';

import { describeFetchError } from '../utils/describe-fetch-error';
import { getSettings } from '../settings/props';
import type { GitlabEvent } from './activity-draft';
import { type GraphqlCall, realGraphql } from './gitlab-timelogs';
import { rememberTimelog } from './undo';

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

// GET against the GitLab REST API of Settings → JSON; the one place here that talks to GitLab over REST (replaced in tests).
export type RestGet = (path: string) => Promise<unknown>;

export const realGet: RestGet = async (path) => {
  const { gitlabUrl, privateToken } = getSettings();

  if (!gitlabUrl || !privateToken) throw new Error('Интеграция с GitLab не настроена: укажите адрес и токен GitLab');

  const url = `${gitlabUrl.replace(/\/+$/, '')}${path}`;
  const response = await gitlabFetch(url, privateToken).catch((error) => {
    throw describeFetchError(error, url);
  });

  return response.json();
};

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// A day here is the UTC date, the same as GitLab's own timelogs (see fetchSpentByDay) — so what is drafted for a day and what is later logged
// for it fall on the same day.
export function assertDate(date: unknown, now: number = Date.now()): string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new Error('Дата должна быть вида ГГГГ-ММ-ДД');
  }

  if (date > isoDay(now)) throw new Error('Время за будущий день не списывают');
  if (Date.parse(`${date}T00:00:00Z`) < now - 62 * DAY_MS) throw new Error('Черновик делается не дальше чем за два месяца');

  return date;
}

// What the owner did on the day, from GitLab's events of their user. `after`/`before` are exclusive dates, so the day before and the day after.
export async function fetchEventsOfDay(date: string, get: RestGet = realGet): Promise<GitlabEvent[]> {
  const configured = getSettings().userId?.trim();
  const userId = configured || String(((await get('/user')) as { id?: number } | null)?.id ?? '');

  if (!userId) throw new Error('GitLab не назвал владельца токена — проверьте токен в Settings');

  const day = Date.parse(`${date}T00:00:00Z`);
  const query = `after=${isoDay(day - DAY_MS)}&before=${isoDay(day + DAY_MS)}&per_page=${PAGE_SIZE}`;
  const events: GitlabEvent[] = [];

  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = (await get(`/users/${encodeURIComponent(userId)}/events?${query}&page=${page}`)) as GitlabEvent[] | null;

    if (!Array.isArray(batch)) break;

    events.push(...batch.filter((event) => (event.created_at ?? '').startsWith(date)));

    if (batch.length < PAGE_SIZE) break;
  }

  return events;
}

const pathOf = (projectId: number, kind: 'Issue' | 'MergeRequest', iid: number) =>
  `/projects/${projectId}/${kind === 'Issue' ? 'issues' : 'merge_requests'}/${iid}`;

// Titles for what the day's pushes pointed at (an event of a push carries only a commit's title). A lookup that fails leaves the title empty.
export async function fillTitles(items: TimesheetDraftItemType[], get: RestGet = realGet): Promise<TimesheetDraftItemType[]> {
  return Promise.all(
    items.map(async (item) => {
      if (item.title) return item;

      try {
        const found = (await get(pathOf(item.projectId, item.kind, item.iid))) as { title?: string } | null;

        return { ...item, title: found?.title ?? '' };
      } catch {
        return item;
      }
    }),
  );
}

const TIMELOG_CREATE = `mutation ($input: TimelogCreateInput!) {
  timelogCreate(input: $input) { errors timelog { id } }
}`;

// GitLab's own duration syntax, in whole minutes: 1.5 → «1h30m», 0.25 → «15m», 2 → «2h».
export function durationOf(hours: number): string {
  const minutes = Math.round(hours * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;

  return `${h ? `${h}h` : ''}${m ? `${m}m` : ''}`;
}

export const MAX_ENTRIES = 20;
export const MAX_ENTRY_HOURS = 12;
export const MAX_TOTAL_HOURS = 16;

// What the confirmation may carry: nothing outside these bounds reaches GitLab, whatever the client sent.
export function parseEntries(raw: unknown): TimesheetApplyEntryType[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('Нечего списывать: список пуст');
  if (raw.length > MAX_ENTRIES) throw new Error(`За раз можно списать не больше ${MAX_ENTRIES} записей`);

  const entries = raw.map((item: Partial<TimesheetApplyEntryType> | null) => {
    const { projectId, kind, iid, hours } = item ?? {};

    if (!Number.isInteger(projectId) || (projectId as number) <= 0 || !Number.isInteger(iid) || (iid as number) <= 0) throw new Error('У записи нет проекта или номера');
    if (kind !== 'Issue' && kind !== 'MergeRequest') throw new Error('Запись должна быть задачей или MR');
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0.25 || hours > MAX_ENTRY_HOURS) throw new Error(`Часы записи — от 0,25 до ${MAX_ENTRY_HOURS}`);

    return { projectId: projectId as number, kind, iid: iid as number, hours: Math.round(hours * 4) / 4 };
  });

  if (entries.reduce((sum, entry) => sum + entry.hours, 0) > MAX_TOTAL_HOURS) throw new Error(`За один день за раз — не больше ${MAX_TOTAL_HOURS} ч`);

  return entries;
}

// Logs each entry on its own issue / merge request for the day (a timelog with `spentAt`, which GitLab's REST add_spent_time cannot take). One failing
// entry does not stop the rest: every result says whether it went in.
export async function applyTimesheetDraft(
  date: string,
  entries: TimesheetApplyEntryType[],
  deps: { get?: RestGet; call?: GraphqlCall } = {},
): Promise<TimesheetApplyResultType> {
  const get = deps.get ?? realGet;
  const call = deps.call ?? realGraphql;
  const results: TimesheetApplyResultType['results'] = [];

  for (const entry of entries) {
    const base = { projectId: entry.projectId, kind: entry.kind, iid: entry.iid, hours: entry.hours };

    try {
      const found = (await get(pathOf(entry.projectId, entry.kind, entry.iid))) as { id?: number } | null;

      if (!found?.id) throw new Error('GitLab не нашёл задачу или MR');

      const data = (await call(TIMELOG_CREATE, {
        input: {
          issuableId: `gid://gitlab/${entry.kind}/${found.id}`,
          timeSpent: durationOf(entry.hours),
          spentAt: `${date}T12:00:00Z`,
          summary: 'reports: по активности за день',
        },
      })) as { timelogCreate?: { errors?: string[]; timelog?: { id?: string } | null } | null } | undefined;
      const errors = data?.timelogCreate?.errors ?? [];

      if (errors.length > 0) throw new Error(errors.join('; '));

      const timelogId = data?.timelogCreate?.timelog?.id;

      if (timelogId) rememberTimelog(timelogId);

      results.push({ ...base, ok: true, ...(timelogId ? { timelogId } : {}) });
    } catch (error) {
      results.push({ ...base, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { date, results };
}
