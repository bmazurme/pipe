// The geometry of the radar chart, apart from React so it can be tested: N axes from the top, clockwise; a value 0..max on an axis is a distance from the centre.

export const RADAR_MAX = 5;

export interface Point {
  x: number;
  y: number;
}

export function pointAt(index: number, count: number, value: number, size: number, padding: number, max = RADAR_MAX): Point {
  const centre = size / 2;
  const radius = (size / 2 - padding) * (Math.min(Math.max(value, 0), max) / max);
  const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;

  return { x: centre + radius * Math.cos(angle), y: centre + radius * Math.sin(angle) };
}

const round = (value: number) => Math.round(value * 10) / 10;

/** `x,y x,y …` for an SVG polygon. A dimension with no data is drawn at the centre (it has no level), not as a low one. */
export function polygonOf(values: Array<number | null>, size: number, padding: number, max = RADAR_MAX): string {
  return values
    .map((value, index) => {
      const point = pointAt(index, values.length, value ?? 0, size, padding, max);

      return `${round(point.x)},${round(point.y)}`;
    })
    .join(' ');
}

/** The grid ring for one level (1..max), as a polygon. */
export function ringOf(level: number, count: number, size: number, padding: number, max = RADAR_MAX): string {
  return polygonOf(Array.from({ length: count }, () => level), size, padding, max);
}

export type Anchor = 'start' | 'middle' | 'end';

/** Where an axis label sits just outside the rim, and which side of the point the text hangs on. */
export function labelAt(index: number, count: number, size: number, padding: number): Point & { anchor: Anchor } {
  const rim = pointAt(index, count, RADAR_MAX, size, padding);
  const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const gap = 10;

  return {
    x: round(rim.x + gap * cos),
    // Two lines hang under the baseline (the name, then the level): above the top vertex both must clear it, under the bottom one there is room.
    y: round(rim.y + gap * sin + (sin > 0.5 ? 8 : sin < -0.5 ? -14 : 0)),
    anchor: Math.abs(cos) < 0.25 ? 'middle' : cos > 0 ? 'start' : 'end',
  };
}
