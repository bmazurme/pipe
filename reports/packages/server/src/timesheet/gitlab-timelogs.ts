import { GitlabApiError, gitlabFetch } from '@pipe/protocol';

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
