import { isWorkerOnline } from './worker-online';

describe('isWorkerOnline', () => {
  const NOW = Date.parse('2026-12-16T12:00:00Z');
  const secondsAgo = (s: number) => new Date(NOW - s * 1000);

  it('is offline for a worker that has never been seen', () => {
    expect(isWorkerOnline(null, NOW)).toBe(false);
  });

  it('is online for a heartbeat 29 s old', () => {
    expect(isWorkerOnline(secondsAgo(29), NOW)).toBe(true);
  });

  it('is offline for a heartbeat 31 s old', () => {
    expect(isWorkerOnline(secondsAgo(31), NOW)).toBe(false);
  });

  it('is offline for a heartbeat 2 min old (the chat used to call this online)', () => {
    expect(isWorkerOnline(secondsAgo(120), NOW)).toBe(false);
  });

  it('defaults "now" to the current time', () => {
    expect(isWorkerOnline(new Date())).toBe(true);
  });
});
