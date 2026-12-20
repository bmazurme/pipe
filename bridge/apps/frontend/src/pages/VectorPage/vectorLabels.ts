import type { VectorOverview, VectorSource } from '../../store/api';

// The words of the Vector page, apart from the components so they can be tested.

export const DIMENSION_SHORT: Record<string, string> = {
  technical: 'Техника',
  analytical: 'Аналитика',
  sales: 'Продажи',
  industry: 'Отрасль',
};

export function percent(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${Math.round(value * 100)}%`;
}

/** A level 0..5 for people; null is «not measured», which is not the same as zero. */
export function levelText(level: number | null): string {
  return level === null ? 'нет данных' : `${Number.isInteger(level) ? level : level.toFixed(1)} из 5`;
}

export function horizonTitle(horizon: number): string {
  return horizon === 1 ? 'Через 1 год' : `Через ${horizon} года`;
}

export function methodLabel(method: string | null): string {
  if (!method) return '';
  if (method === 'counters') return 'по счётчикам';
  if (method === 'rules') return 'по шаблону';
  if (method === 'manual') return 'задан вами';
  if (method.startsWith('model:')) return `модель ${method.slice(6)}`;

  return method;
}

/** What a stored source key means to the owner: `github:ntlstl`, `upload:cv`, `interview`, `signal:github-topics`. */
export function sourceLabel(key: string): string {
  if (key === 'interview') return 'Интервью в Telegram';
  if (key === 'upload:cv') return 'Резюме';
  if (key === 'upload:linkedin') return 'Выгрузка LinkedIn';
  if (key.startsWith('github:')) return `GitHub · ${key.slice(7)}`;
  if (key.startsWith('signal:')) return `Спрос · ${key.slice(7)}`;

  return key;
}

export type Verdict = 'held' | 'moved' | 'fell' | 'gone';

export const VERDICT_LABEL: Record<string, string> = {
  held: 'осталось первым',
  moved: 'сместилось на 2–3 место',
  fell: 'опустилось ниже',
  gone: 'вышло из первой пятёрки',
};

export const VERDICT_THEME: Record<string, 'success' | 'warning' | 'danger' | 'normal'> = {
  held: 'success',
  moved: 'warning',
  fell: 'danger',
  gone: 'danger',
};

/** How a dimension's level changed against the previous version of the profile; null when there is nothing to compare. */
export function trendOf(history: VectorOverview['history'], dimension: string): number | null {
  if (history.length < 2) return null;

  const level = (index: number) => history[index].dimensions.find((point) => point.dimension === dimension)?.level ?? null;
  const now = level(history.length - 1);
  const before = level(history.length - 2);

  if (now === null || before === null) return null;

  return Math.round((now - before) * 10) / 10;
}

export function trendText(delta: number | null): string {
  if (delta === null || delta === 0) return '';

  return delta > 0 ? `▲ +${delta}` : `▼ ${delta}`;
}

/** A source that has never been read OK, or whose last read failed, needs a look. */
export function sourceNeedsAttention(source: VectorSource): boolean {
  return source.lastError !== null || source.lastOkAt === null;
}

/** The `upload:` kinds that exist among the sources, so the page offers to remove exactly what is there. */
export function uploadKindOf(source: VectorSource): 'cv' | 'linkedin' | null {
  if (source.key === 'upload:cv') return 'cv';
  if (source.key === 'upload:linkedin') return 'linkedin';

  return null;
}

export const WEEKDAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
export const WEEKDAYS = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
