import {
  ANOMALY_EVERY_MS,
  BOOT_WINDOW_MS,
  SAMPLE_MS,
  STEADY_EVERY_MS,
  bootTrace,
  formatSample,
  parseCgroupNumber,
  parsePsiSome,
  readContainerMemory,
  startRuntimeMetrics,
  whyEmit,
  type Decision,
  type Reader,
} from './runtime-metrics';

const files =
  (map: Record<string, string>): Reader =>
  (path) =>
    map[path] ?? null;
const calm: Decision = {
  sinceStartMs: BOOT_WINDOW_MS + 1,
  sinceLastLineMs: 1000,
  sinceLastAnomalyMs: Number.POSITIVE_INFINITY,
  blockedMs: 0,
  loopP99Ms: 25,
  memoryRatio: 0.3,
};

describe('parsers', () => {
  it('reads a cgroup number and treats «max» and junk as no number', () => {
    expect(parseCgroupNumber('536870912\n')).toBe(536870912);
    expect(parseCgroupNumber('max\n')).toBeNull();
    expect(parseCgroupNumber(null)).toBeNull();
    expect(parseCgroupNumber('12 abc')).toBeNull();
  });

  it('reads the «some» line of a pressure file', () => {
    const text =
      'some avg10=12.50 avg60=3.00 avg300=0.50 total=99\nfull avg10=7.00 avg60=1.00 avg300=0.00 total=5\n';
    expect(parsePsiSome(text)).toBe(12.5);
    expect(parsePsiSome('')).toBeNull();
    expect(parsePsiSome(null)).toBeNull();
  });
});

describe('readContainerMemory', () => {
  it('reads cgroup v2 with a limit', () => {
    const read = files({
      '/sys/fs/cgroup/memory.current': String(300 * 1024 * 1024),
      '/sys/fs/cgroup/memory.max': String(512 * 1024 * 1024),
    });
    expect(readContainerMemory(read)).toEqual({ usedMb: 300, limitMb: 512 });
  });

  it('says «no limit» for max, and for the near-2^63 number a cgroup v1 host reports', () => {
    expect(
      readContainerMemory(
        files({
          '/sys/fs/cgroup/memory.current': '1048576',
          '/sys/fs/cgroup/memory.max': 'max',
        }),
      ),
    ).toEqual({ usedMb: 1, limitMb: null });
    const v1 = files({
      '/sys/fs/cgroup/memory/memory.usage_in_bytes': '2097152',
      '/sys/fs/cgroup/memory/memory.limit_in_bytes': '9223372036854771712',
    });
    expect(readContainerMemory(v1)).toEqual({ usedMb: 2, limitMb: null });
  });

  it('is null when the host exposes nothing', () => {
    expect(readContainerMemory(files({}))).toBeNull();
  });
});

describe('formatSample', () => {
  it('has the memory, the loop delay and — when known — the container and the pressure', () => {
    const line = formatSample({
      uptimeS: 30,
      rssMb: 150,
      heapMb: 80,
      loopP50Ms: 1,
      loopP99Ms: 9.5,
      loopMaxMs: 40,
      container: { usedMb: 200, limitMb: 512 },
      memPsi: 2.5,
      cpuPsi: 0,
    });
    expect(line).toBe(
      'up=30s rss=150MB heap=80MB loop p50/p99/max=1/9.5/40ms container=200MB/512MB mem-pressure=2.5% cpu-pressure=0%',
    );
  });

  it('leaves out what the host does not know', () => {
    const line = formatSample({
      uptimeS: 1,
      rssMb: 1,
      heapMb: 1,
      loopP50Ms: 0,
      loopP99Ms: 0,
      loopMaxMs: 0,
      container: null,
      memPsi: null,
      cpuPsi: null,
    });
    expect(line).not.toMatch(/container|pressure/);
  });
});

describe('whyEmit', () => {
  it('prints every sample while booting, and rarely afterwards', () => {
    expect(whyEmit({ ...calm, sinceStartMs: 10_000 })).toBe('boot');
    expect(whyEmit(calm)).toBeNull();
    expect(whyEmit({ ...calm, sinceLastLineMs: STEADY_EVERY_MS })).toBe(
      'steady',
    );
  });

  it('warns at once when the loop was blocked, the delay is high or the container is nearly out of memory', () => {
    expect(whyEmit({ ...calm, blockedMs: 2500 })).toMatch(
      /^WARNING the event loop was blocked for ~2\.5s/,
    );
    expect(whyEmit({ ...calm, loopP99Ms: 900 })).toMatch(
      /^WARNING the event-loop delay is high \(p99 900ms\)/,
    );
    expect(whyEmit({ ...calm, memoryRatio: 0.9 })).toMatch(
      /^WARNING the container's memory is at 90% of its limit/,
    );
  });

  it('does not flood: a warning repeats at most once a minute, then the normal rhythm applies', () => {
    const loud = { ...calm, blockedMs: 5000 };
    expect(
      whyEmit({ ...loud, sinceLastAnomalyMs: ANOMALY_EVERY_MS - 1 }),
    ).toBeNull();
    expect(whyEmit({ ...loud, sinceLastAnomalyMs: ANOMALY_EVERY_MS })).toMatch(
      /^WARNING/,
    );
    expect(
      whyEmit({ ...loud, sinceLastAnomalyMs: 1, sinceStartMs: 10_000 }),
    ).toBe('boot');
  });
});

describe('bootTrace', () => {
  it('writes one line with the phase', () => {
    const lines: string[] = [];
    bootTrace('modules loaded', { write: (l) => lines.push(l), env: {} });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^boot: modules loaded \(\+[\d.]+s, rss=\d+MB\)$/);
  });

  it('is silent with RUNTIME_METRICS=off, and never throws', () => {
    const lines: string[] = [];
    bootTrace('x', {
      write: (l) => lines.push(l),
      env: { RUNTIME_METRICS: 'off' },
    });
    expect(lines).toEqual([]);
    expect(() =>
      bootTrace('x', {
        write: () => {
          throw new Error('closed pipe');
        },
        env: {},
      }),
    ).not.toThrow();
  });
});

describe('startRuntimeMetrics', () => {
  let stop: (() => void) | undefined;
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    stop?.();
    stop = undefined;
    jest.useRealTimers();
  });

  it('samples every 10 s during the 3-minute boot window, then only every 5 minutes', () => {
    const lines: string[] = [];
    let t = 1_000_000;
    stop = startRuntimeMetrics({
      env: {},
      write: (l) => lines.push(l),
      read: files({}),
      now: () => t,
    });
    const tick = (n: number) => {
      for (let i = 0; i < n; i++) {
        t += SAMPLE_MS;
        jest.advanceTimersByTime(SAMPLE_MS);
      }
    };
    tick(12); // 2 minutes in
    expect(lines).toHaveLength(12);
    expect(lines[0]).toMatch(
      /^up=10s rss=\d+MB heap=\d+MB loop p50\/p99\/max=/,
    );
    tick(18); // 5 minutes in: the window closed at 3 minutes (the last boot line is at 170 s)
    expect(lines).toHaveLength(17);
    tick(17); // 470 s: five minutes after the last line
    expect(lines).toHaveLength(18);
  });

  it('says so when the loop was blocked for more than a second between two samples', () => {
    const lines: string[] = [];
    let t = 0;
    stop = startRuntimeMetrics({
      env: {},
      write: (l) => lines.push(l),
      read: files({}),
      now: () => t,
    });
    // fast-forward the whole boot window with ordinary ticks
    const ticks = Math.ceil(BOOT_WINDOW_MS / SAMPLE_MS) + 1;
    for (let i = 0; i < ticks; i++) {
      t += SAMPLE_MS;
      jest.advanceTimersByTime(SAMPLE_MS);
    }
    lines.length = 0;
    t += SAMPLE_MS + 4000; // the next tick came 4 s late
    jest.advanceTimersByTime(SAMPLE_MS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^WARNING the event loop was blocked for ~4s: /);
  });

  it('warns when the container is near its limit', () => {
    const lines: string[] = [];
    let t = 0;
    stop = startRuntimeMetrics({
      env: {},
      write: (l) => lines.push(l),
      read: files({
        '/sys/fs/cgroup/memory.current': String(480 * 1024 * 1024),
        '/sys/fs/cgroup/memory.max': String(512 * 1024 * 1024),
      }),
      now: () => t,
    });
    t += SAMPLE_MS;
    jest.advanceTimersByTime(SAMPLE_MS);
    expect(lines[0]).toMatch(
      /^WARNING the container's memory is at 94% of its limit: .*container=480MB\/512MB/,
    );
  });

  it('does nothing with RUNTIME_METRICS=off', () => {
    const lines: string[] = [];
    stop = startRuntimeMetrics({
      env: { RUNTIME_METRICS: 'off' },
      write: (l) => lines.push(l),
      now: () => 0,
    });
    jest.advanceTimersByTime(SAMPLE_MS * 5);
    expect(lines).toEqual([]);
  });

  it('survives a reader or a writer that throws', () => {
    let t = 0;
    stop = startRuntimeMetrics({
      env: {},
      write: () => {
        throw new Error('closed pipe');
      },
      read: () => {
        throw new Error('no such file');
      },
      now: () => t,
    });
    t += SAMPLE_MS;
    expect(() => jest.advanceTimersByTime(SAMPLE_MS)).not.toThrow();
  });
});
