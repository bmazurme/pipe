import {
  decideScripts,
  SCRIPTS_SETTLE_MS,
  type ScriptsFacts,
} from './scripts-auto-update';

const NOW = new Date('2026-11-27T01:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

const facts = (over: Partial<ScriptsFacts> = {}): ScriptsFacts => ({
  host: 'ubuntu-red',
  reportedAt: ago(10 * 60_000),
  mainSha: SHA,
  updatable: 2,
  pending: false,
  last: null,
  fresh: true,
  ...over,
});
const ctx = { now: NOW, anyOtherBusy: false };

describe('decideScripts', () => {
  it('updates a board whose scripts are outdated', () => {
    expect(decideScripts(facts(), ctx)).toEqual({ update: true });
  });

  it('does nothing when nothing that can be updated is outdated', () => {
    expect(decideScripts(facts({ updatable: 0 }), ctx)).toEqual({
      update: false,
      why: 'up to date',
    });
  });

  it('never acts on a report that is not fresh, or while a decision waits, or while another board is being updated', () => {
    expect(decideScripts(facts({ fresh: false }), ctx).update).toBe(false);
    expect(decideScripts(facts({ pending: true }), ctx).update).toBe(false);
    expect(
      decideScripts(facts(), { now: NOW, anyOtherBusy: true }).update,
    ).toBe(false);
  });

  it('waits for a report newer than the last decision, then lets the board settle', () => {
    const last = {
      status: 'applied',
      finishedAt: ago(60_000),
      sha: OTHER,
    };

    // the report was made before the decision finished: it still says «outdated»
    expect(
      decideScripts(facts({ reportedAt: ago(5 * 60_000), last }), ctx),
    ).toEqual({
      update: false,
      why: 'the report is older than the last update',
    });
    // a report after it, but the decision finished a moment ago
    expect(
      decideScripts(facts({ reportedAt: ago(30_000), last }), ctx),
    ).toEqual({ update: false, why: 'the last update was just now' });
    expect(
      decideScripts(
        facts({
          reportedAt: ago(1000),
          last: { ...last, finishedAt: ago(SCRIPTS_SETTLE_MS + 60_000) },
        }),
        ctx,
      ).update,
    ).toBe(true);
  });

  it.each(['failed', 'cancelled', 'applied'])(
    'does not repeat a commit that %s on this board, but takes a newer one',
    (status) => {
      const last = {
        status,
        finishedAt: ago(2 * 60 * 60_000),
        sha: SHA,
      };

      expect(decideScripts(facts({ last }), ctx)).toEqual({
        update: false,
        why: `this commit already ${status} here`,
      });
      expect(
        decideScripts(facts({ last: { ...last, sha: OTHER } }), ctx).update,
      ).toBe(true);
    },
  );

  it('tries again a commit whose decision expired (the board was off)', () => {
    expect(
      decideScripts(
        facts({
          last: {
            status: 'expired',
            finishedAt: ago(2 * 60 * 60_000),
            sha: SHA,
          },
        }),
        ctx,
      ).update,
    ).toBe(true);
  });
});
