import {
  assessRehearsals,
  type RehearsalData,
  rehearsalAlert,
  type RehearsalRow,
} from './rehearsal';

const NOW = new Date('2026-12-18T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

const pass = (daysBack: number, direction = 'to-vm'): RehearsalRow => ({
  ranAt: daysAgo(daysBack),
  data: {
    host: 'mac',
    ok: true,
    leader: direction === 'to-vm' ? 'pi' : 'vm',
    direction,
    seconds: 40,
    checks: [
      { name: 'switch', ok: true },
      { name: 'red-secrets', ok: true },
    ],
  },
});

const refused = (
  daysBack: number,
  checks: RehearsalData['checks'],
  direction = 'to-vm',
): RehearsalRow => ({
  ranAt: daysAgo(daysBack),
  data: {
    host: 'mac',
    ok: false,
    leader: direction === 'to-vm' ? 'pi' : 'vm',
    direction,
    seconds: 40,
    checks,
  },
});

describe('assessRehearsals', () => {
  it('is a warning, not an alarm, before the first rehearsal', () => {
    const result = assessRehearsals([], NOW);

    expect(result.status).toBe('warn');
    expect(result.lastAt).toBeNull();
    expect(rehearsalAlert(result)).toBeNull();
  });

  it('is ok after a fresh good rehearsal and says when the next is due', () => {
    const result = assessRehearsals([pass(2)], NOW);

    expect(result.status).toBe('ok');
    expect(result.reasons).toEqual([]);
    expect(result.direction).toBe('to-vm');
    expect(result.nextDueAt).toBe(daysAgo(-5).toISOString());
  });

  it('is bad when the newest rehearsal was refused, naming each failed check', () => {
    const result = assessRehearsals(
      [
        refused(1, [
          { name: 'switch', ok: false, detail: 'REFUSED: образы не по digest' },
          { name: 'red-secrets', ok: false, detail: 'STALE: copy is old' },
          { name: 'age-key', ok: true },
        ]),
        pass(8),
      ],
      NOW,
    );

    expect(result.status).toBe('bad');
    expect(result.reasons[0]).toContain('плановый переезд');
    expect(result.reasons[0]).toContain('образы не по digest');
    expect(result.reasons[1]).toContain('секреты на red');
    expect(result.failed.map((check) => check.name)).toEqual([
      'switch',
      'red-secrets',
    ]);
    expect(result.lastOkAt).toBe(daysAgo(8).toISOString());
  });

  it('still says a failed rehearsal failed when no check is named', () => {
    const result = assessRehearsals([refused(0, [])], NOW);

    expect(result.status).toBe('bad');
    expect(result.reasons[0]).toContain('не прошла');
  });

  it('is only late (warn) after 10 days and bad after 21', () => {
    expect(assessRehearsals([pass(9)], NOW).status).toBe('ok');
    expect(assessRehearsals([pass(11)], NOW).status).toBe('warn');

    const lost = assessRehearsals([pass(22)], NOW);

    expect(lost.status).toBe('bad');
    expect(lost.reasons[0]).toContain('22 дн');
  });

  it('a good rehearsal after a refused one clears the verdict', () => {
    expect(assessRehearsals([pass(0), refused(7, [])], NOW).status).toBe('ok');
  });
});

describe('rehearsalAlert', () => {
  it('stays quiet for ok and warn', () => {
    expect(rehearsalAlert(assessRehearsals([pass(1)], NOW))).toBeNull();
    expect(rehearsalAlert(assessRehearsals([pass(12)], NOW))).toBeNull();
  });

  it('carries a «ЧТО СДЕЛАТЬ» block with the command for each failed check', () => {
    const text = rehearsalAlert(
      assessRehearsals(
        [
          refused(0, [
            { name: 'switch', ok: false, detail: 'REFUSED: x' },
            { name: 'red-secrets', ok: false, detail: 'STALE: y' },
            { name: 'age-key', ok: false, detail: 'ERROR: z' },
          ]),
        ],
        NOW,
      ),
    );

    expect(text).toContain('ЧТО СДЕЛАТЬ');
    expect(text).toContain('infra/failover/switch-to-vm.sh check');
    expect(text).toContain('infra/failover/prepare-red.sh ');
    expect(text).toContain('prepare-red.sh --verify');
    expect(text).toContain('(и ещё 2)');
  });

  it('points the failed switch at the script of the direction rehearsed', () => {
    const text = rehearsalAlert(
      assessRehearsals(
        [
          refused(
            0,
            [{ name: 'switch', ok: false, detail: 'REFUSED: x' }],
            'to-pi',
          ),
        ],
        NOW,
      ),
    );

    expect(text).toContain('switch-to-pi.sh check');
    expect(text).not.toContain('switch-to-vm.sh');
  });

  it('for «not rehearsed for weeks» says how to run it and how to see the schedule', () => {
    const text = rehearsalAlert(assessRehearsals([pass(30)], NOW));

    expect(text).toContain('Переезд не репетировали 30 дн');
    expect(text).toContain('bash infra/failover/rehearse.sh');
    expect(text).toContain('install-rehearse-mac.sh status');
  });
});
