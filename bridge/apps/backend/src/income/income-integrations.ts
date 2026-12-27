import type { IncomeGrant } from './entities/income-grant.entity';
import type { IncomeIdea } from './entities/income-idea.entity';
import type { IncomeSource } from './entities/income-source.entity';

// What the Income module shows OUTSIDE its page (INCOME-PLAN.md, stage 7): items for the Inbox and the facts the chat gets when the owner asks about
// income. Pure — the services read, this words. No module is named here: Inbox and chat own the interfaces, Income only registers.

const DAY_MS = 24 * 3_600_000;
// A grant is in the Inbox from two weeks before its deadline; an «interesting» one in its last week is more than a note.
const GRANT_SOON_DAYS = 14;
const GRANT_URGENT_DAYS = 7;
const SOURCE_DOWN_MS = 48 * 3_600_000;
const MAX_GRANTS = 3;

export interface InboxEntry {
  id: string;
  severity: 'high' | 'medium' | 'low';
  title: string;
  detail?: string;
  since?: string;
  link: string;
  externalUrl?: string;
}

const day = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

function ideasWord(n: number): string {
  const last = n % 10;
  const tens = n % 100;

  if (last === 1 && tens !== 11) return 'новая идея ждёт';
  if (last >= 2 && last <= 4 && (tens < 12 || tens > 14))
    return 'новые идеи ждут';

  return 'новых идей ждут';
}

export function daysLeft(deadline: string, now: Date): number {
  return Math.ceil(
    (new Date(`${deadline}T00:00:00Z`).getTime() - now.getTime()) / DAY_MS,
  );
}

export interface InboxInput {
  ideas: Array<Pick<IncomeIdea, 'title' | 'status' | 'createdAt'>>;
  grants: Array<
    Pick<
      IncomeGrant,
      'id' | 'title' | 'summary' | 'url' | 'isOpen' | 'deadline' | 'mark'
    >
  >;
  /** Sources with their shown names. */
  sources: Array<
    Pick<IncomeSource, 'lastOkAt' | 'lastError' | 'firstAttemptAt'> & {
      name: string;
    }
  >;
  budget: { used: number; limit: number };
  now: Date;
}

export function inboxEntries(input: InboxInput): InboxEntry[] {
  const { now } = input;
  const entries: InboxEntry[] = [];
  const fresh = input.ideas.filter((idea) => idea.status === 'new');

  if (fresh.length > 0) {
    const oldest = fresh.reduce((a, b) => (a.createdAt < b.createdAt ? a : b));

    entries.push({
      id: 'ideas',
      severity: 'low',
      title: `Доход: ${fresh.length} ${ideasWord(fresh.length)} 👍/👎`,
      detail: fresh
        .slice(0, 3)
        .map((idea) => idea.title)
        .join('; '),
      since: oldest.createdAt.toISOString(),
      link: '/income?tab=ideas',
    });
  }

  const soon = input.grants
    .filter(
      (grant) => grant.isOpen && grant.mark !== 'hidden' && grant.deadline,
    )
    .map((grant) => ({ grant, left: daysLeft(grant.deadline as string, now) }))
    .filter(({ left }) => left >= 0 && left <= GRANT_SOON_DAYS)
    .sort((a, b) => a.left - b.left)
    .slice(0, MAX_GRANTS);

  for (const { grant, left } of soon) {
    entries.push({
      id: `grant:${grant.id}`,
      severity:
        grant.mark === 'interesting' && left <= GRANT_URGENT_DAYS
          ? 'medium'
          : 'low',
      title: `Грант: приём до ${day(grant.deadline as string)} (${left <= 1 ? 'последний день' : `осталось ${left} дн.`}) — ${grant.title}`,
      detail: grant.summary.slice(0, 200) || undefined,
      link: '/income?tab=grants',
      externalUrl: grant.url,
    });
  }

  const down = input.sources.filter((source) => {
    if (!source.lastError) return false;

    const since = source.lastOkAt ?? source.firstAttemptAt;

    return !since || now.getTime() - since.getTime() >= SOURCE_DOWN_MS;
  });

  if (down.length > 0) {
    entries.push({
      id: 'sources',
      severity: 'medium',
      title: `Доход: не читаются источники — ${down.map((source) => source.name).join(', ')}`,
      detail: down
        .map((source) => `${source.name}: ${source.lastError}`)
        .join('; ')
        .slice(0, 300),
      link: '/income?tab=grants',
    });
  }

  if (input.budget.limit > 0 && input.budget.used >= input.budget.limit) {
    entries.push({
      id: 'budget',
      severity: 'low',
      title: 'Доход: недельный лимит запросов к моделям исчерпан',
      detail: `${input.budget.used} из ${input.budget.limit}; до понедельника идеи — без модели. Поднять: Доход → Настройки или /income_budget`,
      link: '/income?tab=settings',
    });
  }

  return entries;
}

// The chat's topic: a message about income, grants, startup ideas or the job market. Word boundaries by \p{L} (JavaScript's \b knows no Cyrillic);
// «доходность» of a fund is not caught.
export const INCOME_TOPIC =
  /(?<!\p{L})(?:доход(?!ност)\p{L}*|заработ\p{L}*|грант\p{L}*|стартап\p{L}*|рын(?:ок|ке|ка)\s+ваканс\p{L}*|income)(?!\p{L})/iu;

export interface ChatInput {
  ideas: Array<Pick<IncomeIdea, 'title' | 'status' | 'problem'>>;
  lastIdeasStatus: string | null;
  grants: Array<
    Pick<IncomeGrant, 'title' | 'isOpen' | 'deadline' | 'mark' | 'url'>
  >;
  market: string;
  budget: { used: number; limit: number };
  sourcesDown: string[];
  now: Date;
}

export function chatFacts(input: ChatInput): string {
  const fresh = input.ideas.filter((idea) => idea.status === 'new');
  const liked = input.ideas.filter((idea) => idea.status === 'liked');
  const open = input.grants.filter(
    (grant) => grant.isOpen && grant.mark !== 'hidden',
  );
  const lines = [
    'Данные модуля «Доход» (только чтение; модель видит их обезличенными по словарю модуля — замены вида ANON_n значат имена владельца):',
    '',
    `Идеи стартапов: новых ${fresh.length}, понравились ${liked.length}. Последний запуск: ${input.lastIdeasStatus ?? 'ещё не было'}.`,
    ...[...liked, ...fresh]
      .slice(0, 6)
      .map(
        (idea) =>
          `- ${idea.title}${idea.status === 'liked' ? ' (👍)' : ''}: ${idea.problem.slice(0, 160)}`,
      ),
    '',
    `Гранты с открытым приёмом: ${open.length}.`,
    ...open
      .slice(0, 6)
      .map(
        (grant) =>
          `- ${grant.title}${grant.deadline ? ` — до ${grant.deadline} (осталось ${daysLeft(grant.deadline, input.now)} дн.)` : ''}${grant.mark === 'interesting' ? ' (отмечен «интересно»)' : ''} ${grant.url}`,
      ),
    '',
    input.market || 'Рынок вакансий: данных пока мало для выводов.',
    '',
    `Запросов к моделям на этой неделе: ${input.budget.used} из ${input.budget.limit}.`,
  ];

  if (input.sourcesDown.length > 0)
    lines.push(`Не читаются источники: ${input.sourcesDown.join(', ')}.`);

  lines.push(
    '',
    'Отвечай по этим данным; решения (подавать ли на грант, браться ли за идею) — за владельцем. Подробности — страница /income.',
  );

  return lines.join('\n');
}
