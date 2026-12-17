import {
  assessPool,
  duePools,
  isProblem,
  markerKey,
  poolsMessage,
  type PoolInput,
  type PoolMember,
  verdictOf,
} from './pool-audit';

const member = (name: string, usable = true, note?: string): PoolMember => ({
  name,
  usable,
  note,
});
const pool = (
  members: PoolMember[] | null,
  over: Partial<PoolInput> = {},
): PoolInput => ({
  id: 'p',
  title: 'Токены Claude',
  purpose: 'задачи и чат',
  members,
  fix: 'добавьте токен',
  ...over,
});

describe('assessPool', () => {
  it('counts the members that can take work, not the ones that merely exist', () => {
    expect(assessPool(pool([member('a'), member('b')])).status).toBe('ok');
    expect(
      assessPool(pool([member('a'), member('b', false, 'отозван')])).status,
    ).toBe('single');
    expect(
      assessPool(pool([member('a', false), member('b', false)])).status,
    ).toBe('empty');
    expect(
      assessPool(pool([member('a'), member('b'), member('c')])),
    ).toMatchObject({ total: 3, usable: 3 });
  });

  it('calls a pool with nothing in it empty, unless it may legitimately not exist', () => {
    expect(assessPool(pool([])).status).toBe('empty');
    expect(assessPool(pool([], { optional: true })).status).toBe('unused');
  });

  it('says «unknown», not «empty», when the pool could not be read', () => {
    expect(assessPool(pool(null)).status).toBe('unknown');
    expect(isProblem(assessPool(pool(null)))).toBe(false);
  });
});

describe('verdictOf', () => {
  it('is bad for an empty pool, a warning for one member or an unreadable pool, and ok otherwise', () => {
    const ok = assessPool(pool([member('a'), member('b')]));
    const single = assessPool(pool([member('a')]));
    const empty = assessPool(pool([]));
    const unknown = assessPool(pool(null));
    const unused = assessPool(pool([], { optional: true }));

    expect(verdictOf([ok, unused])).toBe('ok');
    expect(verdictOf([ok, single])).toBe('warn');
    expect(verdictOf([ok, unknown])).toBe('warn');
    expect(verdictOf([single, empty])).toBe('bad');
    expect(verdictOf([])).toBe('ok');
  });
});

describe('duePools', () => {
  const NOW = new Date('2026-12-18T10:00:00Z');
  const hoursAgo = (hours: number) =>
    new Date(NOW.getTime() - hours * 3_600_000);
  const single = assessPool(pool([member('a')]));
  const empty = assessPool(pool([], { id: 'q', title: 'Воркеры' }));
  const fine = assessPool(pool([member('a'), member('b')], { id: 'r' }));

  it('says a problem the first time, and never about a pool that is fine', () => {
    expect(
      duePools([single, empty, fine], new Map(), NOW).map((item) => item.id),
    ).toEqual(['p', 'q']);
  });

  it('keeps a single member quiet for a week and an empty pool for a day', () => {
    const sent = new Map([
      [markerKey(single), hoursAgo(24 * 6)],
      [markerKey(empty), hoursAgo(23)],
    ]);

    expect(duePools([single, empty], sent, NOW)).toEqual([]);

    const later = new Map([
      [markerKey(single), hoursAgo(24 * 7 + 1)],
      [markerKey(empty), hoursAgo(25)],
    ]);

    expect(
      duePools([single, empty], later, NOW).map((item) => item.id),
    ).toEqual(['p', 'q']);
  });

  it('treats a pool that got worse as a new problem, even right after the old one was said', () => {
    const worse = assessPool(pool([member('a', false)]));
    const sent = new Map([[markerKey(single), hoursAgo(1)]]);

    expect(worse.status).toBe('empty');
    expect(duePools([worse], sent, NOW)).toHaveLength(1);
  });
});

describe('poolsMessage', () => {
  it('names each pool, its members, and the exact way to add one; urgent only when a pool is empty', () => {
    const single = assessPool(
      pool([member('personal'), member('team', false, 'отозван')], {
        fix: 'Worker → добавьте токен Claude',
      }),
    );
    const message = poolsMessage([single]);

    expect(message.urgent).toBe(false);
    expect(message.text).toContain(
      'Токены Claude — годный вариант один (задачи и чат)',
    );
    expect(message.text).toContain('  • personal');
    expect(message.text).toContain('  • team — не годится (отозван)');
    expect(message.text).toContain(
      'ЧТО СДЕЛАТЬ:\n1. Токены Claude: Worker → добавьте токен Claude',
    );
    expect(message.text).toContain('POOL_AUDIT=off');

    const empty = assessPool(
      pool([], { id: 'w', title: 'Воркеры', fix: 'поднимите воркер' }),
    );
    const both = poolsMessage([single, empty]);

    expect(both.urgent).toBe(true);
    expect(both.text.indexOf('Воркеры — годных вариантов нет')).toBeLessThan(
      both.text.indexOf('Токены Claude — годный'),
    );
    expect(both.text).toContain('1. Воркеры: поднимите воркер');
    expect(both.text).toContain(
      '2. Токены Claude: Worker → добавьте токен Claude',
    );
  });
});
