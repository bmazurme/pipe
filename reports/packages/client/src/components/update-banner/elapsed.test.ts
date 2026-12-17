import { describe, expect, it } from 'vitest';

import { formatElapsed } from './elapsed';

describe('formatElapsed', () => {
  it('says seconds, minutes with seconds, then hours with minutes', () => {
    expect(formatElapsed(0)).toBe('0 с');
    expect(formatElapsed(12_500)).toBe('12 с');
    expect(formatElapsed(185_000)).toBe('3 мин 05 с');
    expect(formatElapsed(3_720_000)).toBe('1 ч 02 мин');
    expect(formatElapsed(-5000)).toBe('0 с');
  });
});
