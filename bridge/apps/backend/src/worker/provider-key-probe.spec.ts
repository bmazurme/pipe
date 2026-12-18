import {
  isKeyProbeStatus,
  PROBE_CLAIM_MS,
  PROBE_EVERY_MS,
  probeDue,
  probeNote,
  probeUsable,
} from './provider-key-probe';

const NOW = new Date('2026-12-18T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe('probeDue', () => {
  it('a key never probed is due', () => {
    expect(probeDue({ probedAt: null, probeClaimedAt: null }, NOW)).toBe(true);
  });

  it('a key probed lately is not, one probed a day ago is', () => {
    expect(
      probeDue({ probedAt: ago(3_600_000), probeClaimedAt: null }, NOW),
    ).toBe(false);
    expect(
      probeDue({ probedAt: ago(PROBE_EVERY_MS), probeClaimedAt: null }, NOW),
    ).toBe(true);
  });

  it('a key just handed to a worker is not handed out again until the claim lapses', () => {
    expect(probeDue({ probedAt: null, probeClaimedAt: ago(60_000) }, NOW)).toBe(
      false,
    );
    expect(
      probeDue({ probedAt: null, probeClaimedAt: ago(PROBE_CLAIM_MS) }, NOW),
    ).toBe(true);
  });
});

describe('probeUsable', () => {
  it('only a key the provider refuses, or one with no money, stops being a member', () => {
    expect(probeUsable('auth')).toBe(false);
    expect(probeUsable('quota')).toBe(false);
    expect(probeUsable('ok')).toBe(true);
    expect(probeUsable('error')).toBe(true);
    expect(probeUsable('unreachable')).toBe(true);
    expect(probeUsable(null)).toBe(true);
  });
});

describe('probeNote', () => {
  it('says in words what the status means and adds what the provider said', () => {
    expect(probeNote('auth', '401')).toBe('провайдер не принимает ключ (401)');
    expect(probeNote('quota', null)).toBe(
      'на ключе закончились деньги или лимит',
    );
    expect(probeNote('ok', null)).toBeUndefined();
    expect(probeNote(null, null)).toBeUndefined();
  });
});

describe('isKeyProbeStatus', () => {
  it('knows the five statuses', () => {
    expect(
      ['ok', 'auth', 'quota', 'error', 'unreachable'].every(isKeyProbeStatus),
    ).toBe(true);
    expect(isKeyProbeStatus('great')).toBe(false);
  });
});
