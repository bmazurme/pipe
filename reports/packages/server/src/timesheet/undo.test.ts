import { beforeEach, describe, expect, it } from 'vitest';

import { forgetTimelogs, MAX_UNDO, parseTimelogIds, rememberTimelog, UNDO_MAX_REMEMBERED, UNDO_TTL_MS, undoTimesheetDraft } from './undo';

const ID = (n: number) => `gid://gitlab/Timelog/${n}`;
const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

beforeEach(() => forgetTimelogs());

describe('parseTimelogIds', () => {
  it('accepts GitLab timelog ids, once each, and refuses anything else', () => {
    expect(parseTimelogIds([ID(1), ID(2), ID(1)])).toEqual([ID(1), ID(2)]);
    expect(() => parseTimelogIds([])).toThrow('пуст');
    expect(() => parseTimelogIds('x')).toThrow('пуст');
    expect(() => parseTimelogIds(Array.from({ length: MAX_UNDO + 1 }, (_, n) => ID(n)))).toThrow('не больше');
    expect(() => parseTimelogIds(['gid://gitlab/Issue/5'])).toThrow('Неверный');
    expect(() => parseTimelogIds(['gid://gitlab/Timelog/5; drop'])).toThrow('Неверный');
    expect(() => parseTimelogIds([5])).toThrow('Неверный');
  });
});

describe('undoTimesheetDraft', () => {
  it('deletes what this instance logged, and only that', async () => {
    rememberTimelog(ID(1), NOW);

    const asked: unknown[] = [];
    const result = await undoTimesheetDraft([ID(1), ID(2)], {
      now: NOW + 1000,
      call: async (_query, variables) => {
        asked.push(variables);

        return { timelogDelete: { errors: [] } };
      },
    });

    expect(asked).toEqual([{ input: { id: ID(1) } }]);
    expect(result.results[0]).toEqual({ id: ID(1), ok: true });
    expect(result.results[1]).toMatchObject({ id: ID(2), ok: false });
    expect(result.results[1].error).toContain('удалите её в GitLab');
  });

  it('cannot take the same entry back twice', async () => {
    rememberTimelog(ID(1), NOW);

    const call = async () => ({ timelogDelete: { errors: [] } });

    expect((await undoTimesheetDraft([ID(1)], { now: NOW, call })).results[0].ok).toBe(true);
    expect((await undoTimesheetDraft([ID(1)], { now: NOW, call })).results[0].ok).toBe(false);
  });

  it('forgets an entry after a day', async () => {
    rememberTimelog(ID(1), NOW);

    const result = await undoTimesheetDraft([ID(1)], { now: NOW + UNDO_TTL_MS + 1, call: async () => ({ timelogDelete: { errors: [] } }) });

    expect(result.results[0].ok).toBe(false);
  });

  it('keeps the entry when GitLab refuses, says why, and carries on with the next', async () => {
    rememberTimelog(ID(1), NOW);
    rememberTimelog(ID(2), NOW);

    let calls = 0;
    const call = async () => {
      calls += 1;

      return calls === 1 ? { timelogDelete: { errors: ['нет прав'] } } : { timelogDelete: { errors: [] } };
    };
    const result = await undoTimesheetDraft([ID(1), ID(2)], { now: NOW, call });

    expect(result.results).toEqual([{ id: ID(1), ok: false, error: 'нет прав' }, { id: ID(2), ok: true }]);
    // The refused one can be tried again.
    expect((await undoTimesheetDraft([ID(1)], { now: NOW, call })).results[0].ok).toBe(true);
  });

  it('says so when GitLab does not answer the mutation, or the request fails', async () => {
    rememberTimelog(ID(1), NOW);
    rememberTimelog(ID(2), NOW);

    const nothing = await undoTimesheetDraft([ID(1)], { now: NOW, call: async () => ({ timelogDelete: null }) });
    const broken = await undoTimesheetDraft([ID(2)], {
      now: NOW,
      call: async () => {
        throw new Error('сеть');
      },
    });

    expect(nothing.results[0]).toMatchObject({ ok: false, error: 'GitLab не ответил на удаление' });
    expect(broken.results[0]).toMatchObject({ ok: false, error: 'сеть' });
  });
});

describe('rememberTimelog', () => {
  it('ignores what is not a timelog id, and keeps a bounded memory', async () => {
    rememberTimelog('gid://gitlab/Issue/1', NOW);
    for (let n = 1; n <= UNDO_MAX_REMEMBERED + 5; n++) rememberTimelog(ID(n), NOW);

    const call = async () => ({ timelogDelete: { errors: [] } });

    expect((await undoTimesheetDraft(['gid://gitlab/Timelog/999999'], { now: NOW, call })).results[0].ok).toBe(false);
    expect((await undoTimesheetDraft([ID(1)], { now: NOW, call })).results[0].ok).toBe(false); // the oldest were let go
    expect((await undoTimesheetDraft([ID(UNDO_MAX_REMEMBERED + 5)], { now: NOW, call })).results[0].ok).toBe(true);
  });
});
