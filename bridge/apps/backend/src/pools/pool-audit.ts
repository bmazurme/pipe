// The owner's first standing requirement: every external dependency has at least two interchangeable options. This is the check of it — pure; the
// service reads what exists (tokens, keys, workers, links, sites, channels) and this decides which pools are down to one member, or none, and what
// to say about it. A pool with a single member is a defect to report, not a default to keep.

export type PoolStatus = 'ok' | 'single' | 'empty' | 'unused' | 'unknown';

export interface PoolMember {
  name: string;
  /** Can take work now: not revoked, not silent, not switched off. */
  usable: boolean;
  /** A word on why it is not usable (shown next to it). */
  note?: string;
}

export interface PoolInput {
  id: string;
  title: string;
  /** What the pool is for, in a few words. */
  purpose: string;
  /** null = this pool could not be read just now (the answer is «unknown», not «empty»). */
  members: PoolMember[] | null;
  /** A pool that may legitimately not exist at all (an optional provider): no members is «unused», not a defect. */
  optional?: boolean;
  /** The exact steps that add a second member. Goes into the alert's «ЧТО СДЕЛАТЬ». */
  fix: string;
}

export interface PoolAssessment {
  id: string;
  title: string;
  purpose: string;
  status: PoolStatus;
  total: number;
  usable: number;
  members: PoolMember[];
  fix: string;
}

export function assessPool(input: PoolInput): PoolAssessment {
  const members = input.members ?? [];
  const usable = members.filter((member) => member.usable).length;
  let status: PoolStatus;

  if (input.members === null) status = 'unknown';
  else if (members.length === 0) status = input.optional ? 'unused' : 'empty';
  else if (usable === 0) status = 'empty';
  else if (usable === 1) status = 'single';
  else status = 'ok';

  return {
    id: input.id,
    title: input.title,
    purpose: input.purpose,
    status,
    total: members.length,
    usable,
    members,
    fix: input.fix,
  };
}

/** The worst thing in the list: 'bad' when a pool is empty, 'warn' when one is down to a single member or unreadable, else 'ok'. */
export type PoolsVerdict = 'ok' | 'warn' | 'bad';

export function verdictOf(pools: PoolAssessment[]): PoolsVerdict {
  if (pools.some((pool) => pool.status === 'empty')) return 'bad';
  if (
    pools.some((pool) => pool.status === 'single' || pool.status === 'unknown')
  )
    return 'warn';

  return 'ok';
}

export const isProblem = (pool: PoolAssessment) =>
  pool.status === 'single' || pool.status === 'empty';

/** How long a problem stays quiet after it was said. An empty pool is told every day; a single member is a slower worry. */
export const SAY_AGAIN_MS: Record<'single' | 'empty', number> = {
  single: 7 * 24 * 3_600_000,
  empty: 24 * 3_600_000,
};

export const markerKey = (pool: Pick<PoolAssessment, 'id' | 'status'>) =>
  `pool-audit:${pool.id}:${pool.status}`;

/** The problems that are due to be said: never said in this state, or said long enough ago. A pool that got worse (single → empty) is a new state. */
export function duePools(
  pools: PoolAssessment[],
  sentAt: Map<string, Date>,
  now: Date,
): PoolAssessment[] {
  return pools.filter((pool) => {
    if (!isProblem(pool)) return false;

    const last = sentAt.get(markerKey(pool));

    return (
      !last ||
      now.getTime() - last.getTime() >=
        SAY_AGAIN_MS[pool.status as 'single' | 'empty']
    );
  });
}

const memberLine = (member: PoolMember) =>
  `  • ${member.name}${member.usable ? '' : ` — не годится${member.note ? ` (${member.note})` : ''}`}`;

/** One message for the pools that are due: what is wrong with each and the exact way to add a second member. */
export function poolsMessage(due: PoolAssessment[]): {
  text: string;
  urgent: boolean;
} {
  const empty = due.filter((pool) => pool.status === 'empty');
  const single = due.filter((pool) => pool.status === 'single');
  const lines: string[] = [];

  lines.push(
    empty.length > 0
      ? 'Пулы: есть пустой — без второго варианта система не отказоустойчива, а тут нет и первого.'
      : 'Пулы: на пути стоит ровно один вариант.',
  );
  lines.push(
    'Правило владельца: у каждой внешней зависимости минимум два взаимозаменяемых варианта, чтобы отказ одного не остановил работу.',
  );
  lines.push('');

  const ordered = [...empty, ...single];

  for (const pool of ordered) {
    lines.push(
      `${pool.status === 'empty' ? '✗' : '!'} ${pool.title} — ${pool.status === 'empty' ? 'годных вариантов нет' : 'годный вариант один'} (${pool.purpose})`,
    );
    for (const member of pool.members) lines.push(memberLine(member));
    lines.push('');
  }

  lines.push('ЧТО СДЕЛАТЬ:');
  ordered.forEach((pool, index) =>
    lines.push(`${index + 1}. ${pool.title}: ${pool.fix}`),
  );
  lines.push('');
  lines.push(
    'Сообщение повторяется раз в неделю (пустой пул — раз в сутки), пока годных вариантов не станет два. Выключить: POOL_AUDIT=off в окружении bridge.',
  );

  return { text: lines.join('\n'), urgent: empty.length > 0 };
}
