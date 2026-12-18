// From counts of what the market and the community write about each direction to «demand» and «momentum». Pure. Every source gives, for each direction, one
// number (repositories created lately, articles lately); only the SHARE of a direction inside one reading is compared, so a source that counts in other units
// or whose total grew still says something. A source with no reading, or only an old one, is left out: the demand is the mean of the sources that answered,
// and says so when none did. Momentum needs an earlier reading at least a week older than the latest — before that it is «unknown», never zero.

export interface SignalRow {
  directionId: string;
  source: string;
  value: number;
  observedAt: Date;
}

export interface Demand {
  /** 0..1, the strongest direction of a source = 1; null when no source has a fresh reading. */
  demand: number | null;
  /** -1..1: relative change of the direction's share since an earlier reading; null when there is none to compare with. */
  momentum: number | null;
  /** The sources the demand is made of. */
  sources: string[];
}

export const FRESH_DAYS = 45;
export const MIN_BASELINE_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function sharesOf(rows: SignalRow[]): Map<string, number> | null {
  const total = rows.reduce((sum, row) => sum + Math.max(0, row.value), 0);

  if (total <= 0) return null;

  return new Map(
    rows.map((row) => [row.directionId, Math.max(0, row.value) / total]),
  );
}

export function demandByDirection(
  rows: SignalRow[],
  directionIds: string[],
  now: Date,
): Map<string, Demand> {
  const perDirection = new Map<
    string,
    { demands: number[]; momenta: number[]; sources: string[] }
  >(directionIds.map((id) => [id, { demands: [], momenta: [], sources: [] }]));

  const bySource = new Map<string, SignalRow[]>();

  for (const row of rows) {
    bySource.set(row.source, [...(bySource.get(row.source) ?? []), row]);
  }

  for (const [source, sourceRows] of bySource) {
    const batches = new Map<number, SignalRow[]>();

    for (const row of sourceRows) {
      const key = row.observedAt.getTime();

      batches.set(key, [...(batches.get(key) ?? []), row]);
    }

    const times = [...batches.keys()].sort((a, b) => b - a);
    const latest = times[0];

    if (now.getTime() - latest > FRESH_DAYS * DAY_MS) continue;

    const nowShares = sharesOf(batches.get(latest) ?? []);

    if (!nowShares) continue;

    const earlier = times.find(
      (time) => latest - time >= MIN_BASELINE_DAYS * DAY_MS,
    );
    const thenShares =
      earlier === undefined ? null : sharesOf(batches.get(earlier) ?? []);
    const top = Math.max(...nowShares.values());

    for (const id of directionIds) {
      const entry = perDirection.get(id);
      const share = nowShares.get(id);

      if (!entry || share === undefined) continue;

      entry.demands.push(top > 0 ? share / top : 0);
      entry.sources.push(source);

      const before = thenShares?.get(id);

      if (before !== undefined && before > 0) {
        entry.momenta.push(clamp((share - before) / before, -1, 1));
      }
    }
  }

  const mean = (values: number[]): number | null =>
    values.length === 0
      ? null
      : values.reduce((a, b) => a + b, 0) / values.length;

  return new Map(
    [...perDirection].map(([id, entry]) => [
      id,
      {
        demand: mean(entry.demands),
        momentum: mean(entry.momenta),
        sources: entry.sources,
      },
    ]),
  );
}

export const HORIZONS = [1, 2, 3] as const;
export type Horizon = (typeof HORIZONS)[number];

// How much of a horizon's ranking is the market and how much the owner's present fit: the further away, the less today's skills decide (they can be learned)
// and the more what will be wanted decides.
export const DEMAND_WEIGHT: Record<Horizon, number> = {
  1: 0.2,
  2: 0.4,
  3: 0.6,
};
const MOMENTUM_REACH = 0.25;

export function scoreOf(
  fit: number,
  demand: number | null,
  momentum: number | null,
  horizon: Horizon,
): number {
  const weight = DEMAND_WEIGHT[horizon];
  // No reading at all: neutral, so a missing source never wins or loses a direction by itself.
  const base = demand ?? 0.5;
  const trend = (momentum ?? 0) * MOMENTUM_REACH * (horizon / 3);

  return fit * (1 - weight) + clamp(base + trend, 0, 1) * weight;
}
