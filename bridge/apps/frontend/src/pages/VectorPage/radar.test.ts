import { describe, expect, it } from 'vitest';

import { labelAt, pointAt, polygonOf, ringOf } from './radar';

describe('radar geometry', () => {
  it('puts axis 0 straight up and goes clockwise', () => {
    const top = pointAt(0, 4, 5, 200, 20);
    const right = pointAt(1, 4, 5, 200, 20);
    const bottom = pointAt(2, 4, 5, 200, 20);

    expect(top.x).toBeCloseTo(100);
    expect(top.y).toBeCloseTo(20);
    expect(right.x).toBeCloseTo(180);
    expect(right.y).toBeCloseTo(100);
    expect(bottom.y).toBeCloseTo(180);
  });

  it('scales a value by the maximum and never leaves the chart', () => {
    expect(pointAt(0, 4, 2.5, 200, 20).y).toBeCloseTo(60);
    expect(pointAt(0, 4, 99, 200, 20).y).toBeCloseTo(20);
    expect(pointAt(0, 4, -3, 200, 20).y).toBeCloseTo(100);
  });

  it('draws a dimension with no data at the centre, not as a low level', () => {
    expect(polygonOf([null, null, null, null], 200, 20)).toBe('100,100 100,100 100,100 100,100');
  });

  it('writes a polygon of the values', () => {
    expect(polygonOf([5, 5, 5, 5], 200, 20)).toBe('100,20 180,100 100,180 20,100');
  });

  it('makes a ring per level', () => {
    expect(ringOf(5, 4, 200, 20)).toBe('100,20 180,100 100,180 20,100');
    expect(ringOf(2.5, 4, 200, 20)).toBe('100,60 140,100 100,140 60,100');
  });

  it('hangs a label on the side it is on', () => {
    expect(labelAt(0, 4, 200, 20).anchor).toBe('middle');
    expect(labelAt(1, 4, 200, 20).anchor).toBe('start');
    expect(labelAt(3, 4, 200, 20).anchor).toBe('end');
    expect(labelAt(0, 4, 200, 20).y).toBeLessThan(20);
    expect(labelAt(2, 4, 200, 20).y).toBeGreaterThan(180);
  });
});
