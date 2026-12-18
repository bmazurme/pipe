import { GitlabApiError, gitlabFetch } from '@pipe/protocol';
import type { TimesheetLogEntryType } from '@reports/shared';

import { describeFetchError } from '../utils/describe-fetch-error';
import { getSettings } from '../settings/props';

// A hard stop (5 000 entries a month) so a server that never reports the last page cannot loop forever.
const PAGE_SIZE = 100;
const MAX_PAGES = 50;

const WHO = 'query { currentUser { username } }';
const TIMELOGS = `query ($username: String!, $start: Time!, $end: Time!, $after: String) {
  timelogs(username: $username, startDate: $start, endDate: $end, first: ${PAGE_SIZE}, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { spentAt timeSpent }
  }
}`;

// The same entries with what they were logged on. `reference(full: true)` gives «group/project#12» (an issue's own `project` field does not exist in GraphQL).
const TIMELOG_ENTRIES = `query ($username: String!, $start: Time!, $end: Time!, $after: String) {
  timelogs(username: $username, startDate: $start, endDate: $end, first: ${PAGE_SIZE}, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      spentAt timeSpent summary
      issue { iid title webUrl reference(full: true) }
      mergeRequest { iid title webUrl reference(full: true) }
    }
  }
}`;

export type GraphqlCall = (query: string, variables?: Record<string, unknown>) => Promise<unknown>;

// GitLab's GraphQL sits next to its REST API: …/api/v4 → …/api/graphql. The same token, the same address from Settings.
export function graphqlUrl(gitlabUrl: string): string {
  const trimmed = gitlabUrl.replace(/\/+$/, '');

  return trimmed.replace(/\/api\/v\d+$/, '') + '/api/graphql';
}

function translate(error: unknown, url: string): Error {
  if (error instanceof GitlabApiError) {
    const hint = error.status === 401 ? ' (проверьте токен: нужен scope read_api)' : error.status === 403 ? ' (у токена нет доступа)' : error.status === 404 ? ' (на этом GitLab нет GraphQL)' : '';

    return new Error(`GitLab вернул ошибку ${error.status} при чтении списанного времени${hint}`);
  }

  return describeFetchError(error, url);
}

// The one place that talks to GitLab here: a POST with the query. A POST is never retried by the shared client, which is right for a mutation
// and harmless for a read.
export const realGraphql: GraphqlCall = async (query, variables) => {
  const { gitlabUrl, privateToken } = getSettings();

  if (!gitlabUrl || !privateToken) throw new Error('Интеграция с GitLab не настроена: укажите адрес и токен GitLab');

  const url = graphqlUrl(gitlabUrl);
  const response = await gitlabFetch(url, privateToken, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) }).catch((error) => {
    throw translate(error, url);
  });
  const body = (await response.json().catch(() => null)) as { data?: unknown; errors?: { message?: string }[] } | null;

  if (body?.errors?.length) {
    const message = body.errors.map((error) => error.message ?? '').join('; ');

    // An older GitLab has no such field: say that, not GraphQL's own wording.
    if (/timelogs|Field .* doesn't exist/i.test(message)) {
      throw new Error('Этот GitLab не отдаёт списанное время по дням (нужна версия 15.3 и новее). ' + message);
    }

    throw new Error(`GitLab (GraphQL): ${message}`);
  }

  return body?.data;
};

interface TimelogNode {
  spentAt?: unknown;
  timeSpent?: unknown;
}

interface TimelogPage {
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
  nodes?: TimelogNode[];
}

const pad = (value: number) => String(value).padStart(2, '0');

// Seconds logged by the token's owner on each day of the month. A day is the date part of `spentAt` as GitLab stores it (UTC): an entry made
// at 01:00 Moscow time with no date given belongs to the day before.
export async function fetchSpentByDay(year: number, month: number, call: GraphqlCall = realGraphql): Promise<Map<string, number>> {
  const who = (await call(WHO)) as { currentUser?: { username?: string } | null } | undefined;
  const username = who?.currentUser?.username;

  if (!username) throw new Error('GitLab не назвал владельца токена — проверьте токен в Settings');

  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const start = `${year}-${pad(month)}-01T00:00:00Z`;
  const end = `${year}-${pad(month)}-${pad(lastDay)}T23:59:59Z`;
  const monthPrefix = `${year}-${pad(month)}-`;
  const seconds = new Map<string, number>();
  let after: string | null = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const data = (await call(TIMELOGS, { username, start, end, after })) as { timelogs?: TimelogPage } | undefined;
    const timelogs = data?.timelogs;

    for (const node of timelogs?.nodes ?? []) {
      const date = typeof node.spentAt === 'string' ? node.spentAt.slice(0, 10) : '';
      const spent = Number(node.timeSpent);

      // A negative entry (time taken back) counts; one outside the month (the range is by time, the day is UTC) or without a date does not.
      if (date.startsWith(monthPrefix) && Number.isFinite(spent)) seconds.set(date, (seconds.get(date) ?? 0) + spent);
    }

    if (!timelogs?.pageInfo?.hasNextPage || !timelogs.pageInfo.endCursor) break;
    after = timelogs.pageInfo.endCursor;
  }

  return seconds;
}

interface TimelogEntryNode extends TimelogNode {
  summary?: unknown;
  issue?: { iid?: unknown; title?: unknown; webUrl?: unknown; reference?: unknown } | null;
  mergeRequest?: { iid?: unknown; title?: unknown; webUrl?: unknown; reference?: unknown } | null;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

// What was logged in the month, one entry per task and day (several entries on the same task that day are added up, their comments kept). The token's
// owner only, like fetchSpentByDay; the day is the UTC date of `spentAt`. Entries on neither an issue nor a merge request (there are none in GitLab,
// but a future schema might add them) are left out rather than guessed at.
export async function fetchMonthEntries(year: number, month: number, call: GraphqlCall = realGraphql): Promise<TimesheetLogEntryType[]> {
  const who = (await call(WHO)) as { currentUser?: { username?: string } | null } | undefined;
  const username = who?.currentUser?.username;

  if (!username) throw new Error('GitLab не назвал владельца токена — проверьте токен в Settings');

  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const start = `${year}-${pad(month)}-01T00:00:00Z`;
  const end = `${year}-${pad(month)}-${pad(lastDay)}T23:59:59Z`;
  const monthPrefix = `${year}-${pad(month)}-`;
  const byKey = new Map<string, TimesheetLogEntryType & { seconds: number }>();
  let after: string | null = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const data = (await call(TIMELOG_ENTRIES, { username, start, end, after })) as { timelogs?: { pageInfo?: TimelogPage['pageInfo']; nodes?: TimelogEntryNode[] } } | undefined;
    const timelogs = data?.timelogs;

    for (const node of timelogs?.nodes ?? []) {
      const date = typeof node.spentAt === 'string' ? node.spentAt.slice(0, 10) : '';
      const spent = Number(node.timeSpent);
      const kind = node.issue ? 'Issue' : node.mergeRequest ? 'MergeRequest' : null;
      const target = node.issue ?? node.mergeRequest;

      if (!date.startsWith(monthPrefix) || !Number.isFinite(spent) || !kind || !target) continue;

      const reference = text(target.reference) || `${kind === 'Issue' ? '#' : '!'}${String(target.iid ?? '')}`;
      const key = `${date}|${reference}`;
      const entry = byKey.get(key) ?? { date, kind, reference, title: text(target.title), url: text(target.webUrl), hours: 0, summaries: [], seconds: 0 };
      const summary = text(node.summary).trim();

      entry.seconds += spent;
      if (summary && !entry.summaries.includes(summary)) entry.summaries.push(summary);
      byKey.set(key, entry);
    }

    if (!timelogs?.pageInfo?.hasNextPage || !timelogs.pageInfo.endCursor) break;
    after = timelogs.pageInfo.endCursor;
  }

  return [...byKey.values()]
    .map(({ seconds, ...entry }) => ({ ...entry, hours: Math.round(seconds / 60) / 60 }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference));
}
