import type {
  GitlabGroupType,
  GitlabMilestoneType,
  MilestoneInputType,
  MilestoneUpdateType,
  YearMilestonesResultType,
} from '@reports/shared';
import { GitlabApiError, gitlabFetch as sharedGitlabFetch } from '@pipe/protocol';

import { describeFetchError } from '../utils/describe-fetch-error';
import { getSettings } from '../settings/props';
import { yearMilestones } from './year-milestones';

const PER_PAGE = 100;
// A hard stop (2 000 rows) so a server that never reports the last page cannot loop forever.
const MAX_PAGES = 20;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function credentials() {
  const { gitlabUrl, privateToken } = getSettings();

  if (!gitlabUrl || !privateToken) {
    throw new Error('Интеграция с GitLab не настроена: укажите адрес и токен GitLab');
  }

  return { apiUrl: gitlabUrl.replace(/\/+$/, ''), token: privateToken };
}

function translate(error: unknown, url: string): Error {
  if (error instanceof GitlabApiError) {
    let detail = error.body;

    // GitLab answers {"message": "..."} (or {"message": {"title": ["..."]}}); show the words, not the JSON.
    try {
      const parsed = JSON.parse(error.body) as { message?: unknown; error?: unknown };
      const message = parsed.message ?? parsed.error;

      if (message !== undefined) detail = typeof message === 'string' ? message : JSON.stringify(message);
    } catch {
      // not JSON: the raw body stays
    }

    const hint = error.status === 401 ? ' (проверьте токен)' : error.status === 403 ? ' (нет прав на это действие в группе)' : error.status === 404 ? ' (не найдено или нет доступа)' : '';

    return new Error(`GitLab API вернул ошибку ${error.status}${hint}${detail ? `: ${detail}` : ''}`);
  }

  return describeFetchError(error, url);
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const { apiUrl, token } = credentials();
  const url = `${apiUrl}${path}`;

  return sharedGitlabFetch(url, token, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } }).catch((error) => {
    throw translate(error, url);
  });
}

async function listAll<T>(path: string): Promise<T[]> {
  const rows: T[] = [];
  const separator = path.includes('?') ? '&' : '?';

  for (let page = 1; page <= MAX_PAGES; page++) {
    const response = await call(`${path}${separator}per_page=${PER_PAGE}&page=${page}`);
    const batch = (await response.json()) as T[];

    rows.push(...batch);

    if (batch.length < PER_PAGE) break;
  }

  return rows;
}

// A group id is numeric or an URL-encoded path; the UI only ever sends the numeric id.
export function parseGroupId(value: unknown): string {
  const id = String(value ?? '').trim();

  if (!/^\d+$/.test(id)) throw new Error('Некорректный идентификатор группы');

  return id;
}

export function parseMilestoneId(value: unknown): string {
  const id = String(value ?? '').trim();

  if (!/^\d+$/.test(id)) throw new Error('Некорректный идентификатор milestone');

  return id;
}

type RawGroup = { id: number; name: string; full_path: string };
type RawMilestone = { id: number; title: string; description: string | null; start_date: string | null; due_date: string | null; state: string; web_url?: string };

const toMilestone = (raw: RawMilestone): GitlabMilestoneType => ({
  id: raw.id,
  title: raw.title,
  description: raw.description ?? '',
  startDate: raw.start_date,
  dueDate: raw.due_date,
  state: raw.state === 'closed' ? 'closed' : 'active',
  webUrl: raw.web_url ?? '',
});

export async function listGroups(): Promise<GitlabGroupType[]> {
  // min_access_level=10: only the groups the token's user is a member of (not every public group on the instance).
  // order_by takes only name | path | id | similarity (full_path is a 400 «order_by does not have a valid value»): the list is put in
  // full-path order here, which is the order a person looks a nested group up in.
  const groups = await listAll<RawGroup>('/groups?min_access_level=10&order_by=path&sort=asc');

  return groups
    .map((group) => ({ id: group.id, name: group.name, fullPath: group.full_path }))
    .sort((a, b) => a.fullPath.localeCompare(b.fullPath));
}

export async function listMilestones(groupId: string): Promise<GitlabMilestoneType[]> {
  // Newest first by due date is what a person looks for; GitLab has no such order, so the list is sorted here.
  const rows = (await listAll<RawMilestone>(`/groups/${groupId}/milestones?include_parent_milestones=false`)).map(toMilestone);

  return rows.sort((a, b) => (b.dueDate ?? '').localeCompare(a.dueDate ?? '') || a.title.localeCompare(b.title));
}

function checkDates(startDate: string | null | undefined, dueDate: string | null | undefined) {
  for (const date of [startDate, dueDate]) {
    if (date && !ISO_DATE.test(date)) throw new Error('Дата должна быть в формате ГГГГ-ММ-ДД');
  }

  if (startDate && dueDate && startDate > dueDate) throw new Error('Дата начала позже даты окончания');
}

// The body GitLab wants: snake_case, and an empty date as an empty string (that is how a date is cleared).
function toBody(input: MilestoneUpdateType): Record<string, string> {
  const body: Record<string, string> = {};

  if (input.title !== undefined) body.title = input.title.trim();
  if (input.description !== undefined) body.description = input.description;
  if (input.startDate !== undefined) body.start_date = input.startDate ?? '';
  if (input.dueDate !== undefined) body.due_date = input.dueDate ?? '';
  if (input.state !== undefined) body.state_event = input.state === 'closed' ? 'close' : 'activate';

  return body;
}

export async function createMilestone(groupId: string, input: MilestoneInputType): Promise<GitlabMilestoneType> {
  if (!input?.title?.trim()) throw new Error('У milestone должно быть название');

  checkDates(input.startDate, input.dueDate);

  const response = await call(`/groups/${groupId}/milestones`, { method: 'POST', body: JSON.stringify(toBody(input)) });

  return toMilestone((await response.json()) as RawMilestone);
}

export async function updateMilestone(groupId: string, milestoneId: string, input: MilestoneUpdateType): Promise<GitlabMilestoneType> {
  if (input.title !== undefined && !input.title.trim()) throw new Error('У milestone должно быть название');

  checkDates(input.startDate, input.dueDate);

  const response = await call(`/groups/${groupId}/milestones/${milestoneId}`, { method: 'PUT', body: JSON.stringify(toBody(input)) });

  return toMilestone((await response.json()) as RawMilestone);
}

// 13 milestones for one year. A title the group already has is left alone (so pressing the button twice is harmless), and one that GitLab refuses
// does not stop the others: the result says what was created, skipped and failed.
export async function addYearMilestones(groupId: string, year: number): Promise<YearMilestonesResultType> {
  const existing = new Set((await listMilestones(groupId)).map((milestone) => milestone.title));
  const result: YearMilestonesResultType = { created: [], skipped: [], failed: [] };

  for (const definition of yearMilestones(year)) {
    if (existing.has(definition.title)) {
      result.skipped.push(definition.title);
      continue;
    }

    try {
      await createMilestone(groupId, definition);
      result.created.push(definition.title);
    } catch (error) {
      result.failed.push({ title: definition.title, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  return result;
}
