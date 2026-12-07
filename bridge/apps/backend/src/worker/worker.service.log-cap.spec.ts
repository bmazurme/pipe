import { MAX_JOB_LOG_CHARS, jobLogTruncationMarker } from './worker.limits';

describe('job log cap', () => {
  it('has a marker naming the cap', () => {
    expect(MAX_JOB_LOG_CHARS).toBeGreaterThan(64 * 1024);
    expect(jobLogTruncationMarker()).toBe(
      `\n[log truncated at ${MAX_JOB_LOG_CHARS} chars — the rest of this run is not stored]\n`,
    );
  });
});
