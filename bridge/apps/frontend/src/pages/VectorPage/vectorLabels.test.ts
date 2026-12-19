import { describe, expect, it } from 'vitest';

import type { VectorOverview, VectorSource } from '../../store/api';
import { horizonTitle, levelText, methodLabel, percent, sourceLabel, sourceNeedsAttention, trendOf, trendText, uploadKindOf } from './vectorLabels';

const point = (technical: number | null, sales: number | null = null) => ({
  at: '2027-01-01T00:00:00.000Z',
  dimensions: [
    { dimension: 'technical', level: technical },
    { dimension: 'sales', level: sales },
  ],
});

const source = (over: Partial<VectorSource>): VectorSource => ({ key: 'github:a', type: 'github', lastSyncAt: null, lastOkAt: null, lastError: null, items: 0, ...over });

describe('vector labels', () => {
  it('says «no data» for a skill that is not measured, and shows a level otherwise', () => {
    expect(levelText(null)).toBe('нет данных');
    expect(levelText(3)).toBe('3 из 5');
    expect(levelText(2.5)).toBe('2.5 из 5');
    expect(levelText(0)).toBe('0 из 5');
  });

  it('shows a share, or a dash for none', () => {
    expect(percent(0.456)).toBe('46%');
    expect(percent(null)).toBe('—');
    expect(percent(undefined)).toBe('—');
  });

  it('titles the horizons', () => {
    expect(horizonTitle(1)).toBe('Через 1 год');
    expect(horizonTitle(2)).toBe('Через 2 года');
    expect(horizonTitle(3)).toBe('Через 3 года');
  });

  it('names how a level was made', () => {
    expect(methodLabel('counters')).toBe('по счётчикам');
    expect(methodLabel('model:haiku')).toBe('модель haiku');
    expect(methodLabel('rules')).toBe('по шаблону');
    expect(methodLabel(null)).toBe('');
  });

  it('names the sources', () => {
    expect(sourceLabel('upload:cv')).toBe('Резюме');
    expect(sourceLabel('upload:linkedin')).toBe('Выгрузка LinkedIn');
    expect(sourceLabel('github:ntlstl')).toBe('GitHub · ntlstl');
    expect(sourceLabel('interview')).toBe('Интервью в Telegram');
    expect(sourceLabel('signal:habr')).toBe('Спрос · habr');
    expect(sourceLabel('other')).toBe('other');
  });

  it('compares the last two versions of the profile only', () => {
    expect(trendOf([point(2)], 'technical')).toBeNull();
    expect(trendOf([point(2), point(3.4)], 'technical')).toBe(1.4);
    expect(trendOf([point(3), point(2)], 'technical')).toBe(-1);
    expect(trendOf([point(null), point(2)], 'technical')).toBeNull();
    expect(trendOf([point(1, 1), point(1, 2)] as VectorOverview['history'], 'sales')).toBe(1);
  });

  it('writes a trend only when there is one', () => {
    expect(trendText(null)).toBe('');
    expect(trendText(0)).toBe('');
    expect(trendText(0.5)).toBe('▲ +0.5');
    expect(trendText(-1)).toBe('▼ -1');
  });

  it('flags a source that failed or was never read', () => {
    expect(sourceNeedsAttention(source({ lastOkAt: '2027-01-01T00:00:00Z' }))).toBe(false);
    expect(sourceNeedsAttention(source({ lastOkAt: '2027-01-01T00:00:00Z', lastError: 'x' }))).toBe(true);
    expect(sourceNeedsAttention(source({}))).toBe(true);
  });

  it('knows which sources are uploads', () => {
    expect(uploadKindOf(source({ key: 'upload:cv' }))).toBe('cv');
    expect(uploadKindOf(source({ key: 'upload:linkedin' }))).toBe('linkedin');
    expect(uploadKindOf(source({ key: 'github:a' }))).toBeNull();
  });
});
