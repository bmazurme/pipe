import { readFileSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';

/**
 * What the backend says about ITSELF while it boots and while it runs (CORE-SPLIT-PLAN S0.3).
 *
 * Why it exists: on 2026-12-25 a new backend ran for 150 s without writing one line to its log and without ever
 * listening, and Swarm rolled the release back; earlier backends had died «unhealthy» after 10–18 quiet minutes. Nothing
 * told us whether the process was stuck loading modules, stuck in a migration, starved of CPU/memory or blocked in its own
 * code. Now it prints:
 *   - boot phases (`bootTrace`): «node started» as the FIRST import of main.ts, «modules loaded», «application created»,
 *     «listening» — a boot that goes quiet shows exactly where;
 *   - a sample line (`startRuntimeMetrics`): every 10 s for the first 3 minutes, then every 5 minutes, and at once when
 *     something looks wrong — the event loop was blocked for a second or more, its 99th-percentile delay is high, or the
 *     container's memory is at 85 % of its limit. A sample has the process memory, the event-loop delay, the container's
 *     memory (cgroup) and the kernel's memory/CPU pressure (PSI) when the host exposes them.
 * It only writes to stdout (no endpoint, no database, no new dependency), never throws, and RUNTIME_METRICS=off silences it.
 */

export const SAMPLE_MS = 10_000;
/** monitorEventLoopDelay's own timer period: an idle process measures about this much, so it is subtracted. */
export const LOOP_RESOLUTION_MS = 20;
export const BOOT_WINDOW_MS = 3 * 60_000;
export const STEADY_EVERY_MS = 5 * 60_000;
export const BLOCKED_MS = 1_000;
export const LOOP_P99_MS = 500;
export const MEMORY_RATIO = 0.85;
export const ANOMALY_EVERY_MS = 60_000;

const MB = 1024 * 1024;

export type Reader = (path: string) => string | null;
const readFile: Reader = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

/** «max» (no limit) and anything that is not a plain non-negative integer → null. */
export function parseCgroupNumber(text: string | null): number | null {
  const t = (text ?? '').trim();
  return /^\d+$/.test(t) ? Number(t) : null;
}

/** `some avg10=1.23 avg60=0.40 avg300=0.10 total=123` → 1.23 (the share of the last 10 s some task waited), else null. */
export function parsePsiSome(text: string | null): number | null {
  const m = /^some\s+avg10=(\d+(?:\.\d+)?)/m.exec(text ?? '');
  return m ? Number(m[1]) : null;
}

export interface ContainerMemory {
  usedMb: number;
  /** null: no limit (or it is the host's, i.e. absurdly large). */
  limitMb: number | null;
}

/** cgroup v2 first, then v1. A v1 «no limit» is a number near 2^63. */
export function readContainerMemory(
  read: Reader = readFile,
): ContainerMemory | null {
  const used =
    parseCgroupNumber(read('/sys/fs/cgroup/memory.current')) ??
    parseCgroupNumber(read('/sys/fs/cgroup/memory/memory.usage_in_bytes'));
  if (used === null) return null;
  const rawLimit =
    parseCgroupNumber(read('/sys/fs/cgroup/memory.max')) ??
    parseCgroupNumber(read('/sys/fs/cgroup/memory/memory.limit_in_bytes'));
  const limit = rawLimit !== null && rawLimit < 2 ** 50 ? rawLimit : null;
  return {
    usedMb: Math.round(used / MB),
    limitMb: limit === null ? null : Math.round(limit / MB),
  };
}

export interface Sample {
  uptimeS: number;
  rssMb: number;
  heapMb: number;
  loopP50Ms: number;
  loopP99Ms: number;
  loopMaxMs: number;
  container: ContainerMemory | null;
  memPsi: number | null;
  cpuPsi: number | null;
}

export function formatSample(s: Sample): string {
  const parts = [
    `up=${s.uptimeS}s`,
    `rss=${s.rssMb}MB`,
    `heap=${s.heapMb}MB`,
    `loop p50/p99/max=${s.loopP50Ms}/${s.loopP99Ms}/${s.loopMaxMs}ms`,
  ];
  if (s.container) {
    parts.push(
      `container=${s.container.usedMb}MB/${s.container.limitMb === null ? 'no-limit' : `${s.container.limitMb}MB`}`,
    );
  }
  if (s.memPsi !== null) parts.push(`mem-pressure=${s.memPsi}%`);
  if (s.cpuPsi !== null) parts.push(`cpu-pressure=${s.cpuPsi}%`);
  return parts.join(' ');
}

export interface Decision {
  sinceStartMs: number;
  sinceLastLineMs: number;
  sinceLastAnomalyMs: number;
  blockedMs: number;
  loopP99Ms: number;
  memoryRatio: number | null;
}

/** Why a line is printed now, or null for «not yet». Anomalies are throttled so a pegged process does not flood the log. */
export function whyEmit(d: Decision): string | null {
  const anomaly =
    d.blockedMs >= BLOCKED_MS
      ? `the event loop was blocked for ~${Math.round(d.blockedMs / 100) / 10}s`
      : d.loopP99Ms >= LOOP_P99_MS
        ? `the event-loop delay is high (p99 ${d.loopP99Ms}ms)`
        : d.memoryRatio !== null && d.memoryRatio >= MEMORY_RATIO
          ? `the container's memory is at ${Math.round(d.memoryRatio * 100)}% of its limit`
          : null;
  if (anomaly && d.sinceLastAnomalyMs >= ANOMALY_EVERY_MS)
    return `WARNING ${anomaly}`;
  if (d.sinceStartMs < BOOT_WINDOW_MS) return 'boot';
  if (d.sinceLastLineMs >= STEADY_EVERY_MS) return 'steady';
  return null;
}

export interface Options {
  env?: NodeJS.ProcessEnv;
  write?: (line: string) => void;
  read?: Reader;
  now?: () => number;
}

const defaultWrite = (line: string): void => {
  process.stdout.write(`${new Date().toISOString()} [runtime] ${line}\n`);
};

const enabled = (env: NodeJS.ProcessEnv): boolean =>
  (env.RUNTIME_METRICS ?? 'on').toLowerCase() !== 'off';

/** One line for a boot phase: «node started», «modules loaded», … with the seconds since the process began. */
export function bootTrace(phase: string, options: Options = {}): void {
  if (!enabled(options.env ?? process.env)) return;
  try {
    const rss = Math.round(process.memoryUsage().rss / MB);
    (options.write ?? defaultWrite)(
      `boot: ${phase} (+${process.uptime().toFixed(1)}s, rss=${rss}MB)`,
    );
  } catch {
    /* a diagnostic must never take the process down */
  }
}

/** Starts the sampler; returns a function that stops it. Its timer is unref'd, it never keeps the process alive. */
export function startRuntimeMetrics(options: Options = {}): () => void {
  const env = options.env ?? process.env;
  if (!enabled(env)) return () => undefined;
  const write = options.write ?? defaultWrite;
  const read = options.read ?? readFile;
  const now = options.now ?? Date.now;
  const histogram = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  histogram.enable();
  const started = now();
  let lastTick = started;
  let lastLine = 0;
  let lastAnomaly = Number.NEGATIVE_INFINITY;

  const timer = setInterval(() => {
    try {
      const t = now();
      const blockedMs = Math.max(0, t - lastTick - SAMPLE_MS);
      lastTick = t;
      // nanoseconds → milliseconds with two decimals, minus the timer's own period (an idle loop reads ~0)
      const ms = (ns: number) =>
        Math.max(
          0,
          Math.round(
            ((Number.isFinite(ns) ? ns : 0) / 1e6 - LOOP_RESOLUTION_MS) * 100,
          ) / 100,
        );
      const container = readContainerMemory(read);
      const sample: Sample = {
        uptimeS: Math.round((t - started) / 1000),
        rssMb: Math.round(process.memoryUsage().rss / MB),
        heapMb: Math.round(process.memoryUsage().heapUsed / MB),
        loopP50Ms: ms(histogram.percentile(50)),
        loopP99Ms: ms(histogram.percentile(99)),
        loopMaxMs: ms(histogram.max),
        container,
        memPsi: parsePsiSome(read('/proc/pressure/memory')),
        cpuPsi: parsePsiSome(read('/proc/pressure/cpu')),
      };
      histogram.reset();
      const why = whyEmit({
        sinceStartMs: t - started,
        sinceLastLineMs: t - lastLine,
        sinceLastAnomalyMs: t - lastAnomaly,
        // a block that ended before this tick does not show as drift of the tick itself, but it is the histogram's maximum
        blockedMs: Math.max(blockedMs, sample.loopMaxMs),
        loopP99Ms: sample.loopP99Ms,
        memoryRatio:
          container && container.limitMb
            ? container.usedMb / container.limitMb
            : null,
      });
      if (!why) return;
      lastLine = t;
      if (why.startsWith('WARNING')) lastAnomaly = t;
      write(
        `${why.startsWith('WARNING') ? `${why}: ` : ''}${formatSample(sample)}`,
      );
    } catch {
      /* a diagnostic must never take the process down */
    }
  }, SAMPLE_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    histogram.disable();
  };
}
