import { findSkill } from './taxonomy';

// What the owner reads in Telegram. Pure: it takes the rows of one forecast run, already unpacked.

export interface ForecastLine {
  horizon: number;
  rank: number;
  directionName: string;
  fit: number;
  coverage: number;
  demand: number | null;
  momentum: number | null;
  sources: string[];
  gaps: Array<{ skillId: string; have: number; need: number }>;
  unknown: string[];
  method: string;
  probability: number | null;
  assumptions: string[];
  indicators: string[];
  firstStep: string | null;
}

const MAX_CHARS = 3800;
const TOP = 3;

const pct = (value: number): string => `${Math.round(value * 100)}%`;
const skillName = (id: string): string => findSkill(id)?.name ?? id;

function years(horizon: number): string {
  return horizon === 1 ? 'Через 1 год' : `Через ${horizon} года`;
}

function trend(momentum: number | null): string {
  if (momentum === null)
    return 'динамики пока нет (нужен второй замер через неделю)';
  if (momentum > 0.1) return `рост интереса ↑ ${pct(momentum)}`;
  if (momentum < -0.1) return `интерес падает ↓ ${pct(-momentum)}`;

  return 'интерес ровный →';
}

function lineText(line: ForecastLine, detailed: boolean): string[] {
  const out = [
    `${line.rank}. ${line.directionName} — подходит на ${pct(line.fit)} (замерено ${pct(line.coverage)} нужных навыков); ${
      line.demand === null
        ? 'спрос не измерен'
        : `спрос ${pct(line.demand)} (${line.sources.join(', ')}), ${trend(line.momentum)}`
    }`,
  ];

  if (line.gaps.length > 0) {
    out.push(
      `   Не хватает: ${line.gaps
        .slice(0, 3)
        .map((gap) => `${skillName(gap.skillId)} ${gap.have}→${gap.need}`)
        .join('; ')}`,
    );
  }

  if (line.unknown.length > 0) {
    out.push(
      `   Не измерено: ${line.unknown
        .slice(0, 3)
        .map(skillName)
        .join(
          '; ',
        )}${line.unknown.length > 3 ? ` и ещё ${line.unknown.length - 3}` : ''}`,
    );
  }

  if (detailed && line.assumptions.length > 0) {
    out.push(`   Допущения: ${line.assumptions.join(' · ')}`);
  }

  if (detailed && line.indicators.length > 0) {
    out.push(`   Что проверить через год: ${line.indicators.join(' · ')}`);
  }

  if (line.firstStep) {
    out.push(
      `   Первый шаг: ${line.firstStep}${line.probability === null ? '' : ` [оценка модели: ${pct(line.probability)}]`}`,
    );
  }

  return out;
}

export function directionsText(
  lines: ForecastLine[],
  runAt: Date | null,
  horizon: number | null,
): string {
  if (lines.length === 0) {
    return 'Прогноза ещё нет. Он строится по профилю: сначала /vector_sync, затем /vector_forecast.';
  }

  const horizons = [...new Set(lines.map((line) => line.horizon))]
    .sort((a, b) => a - b)
    .filter((value) => horizon === null || value === horizon);
  const out: string[] = [
    `Направления на ${horizon === null ? '1, 2 и 3 года' : `${horizon} ${horizon === 1 ? 'год' : 'года'}`}${runAt ? ` (расчёт от ${runAt.toISOString().slice(0, 10)})` : ''}:`,
  ];

  for (const value of horizons) {
    const top = lines
      .filter((line) => line.horizon === value)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, TOP);

    out.push('', `${years(value)}:`);

    for (const line of top)
      out.push(...lineText(line, line.rank === 1 && horizon !== null));
  }

  out.push(
    '',
    'Как читать: «подходит» — насколько нынешние навыки закрывают требования направления (не измеренные навыки считаются наполовину, не нулём); спрос — по открытым источникам, не по вакансиям; оценка модели — её суждение, а не расчёт.',
    'Подробно по одному горизонту: /vector_directions 1|2|3 · пересчитать: /vector_forecast · измерить недостающее: /vector_ask',
  );

  const text = out.join('\n');

  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text;
}
