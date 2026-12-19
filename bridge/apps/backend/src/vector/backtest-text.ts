import type { BacktestReport, HorizonCheck } from './backtest';

// The text of the backtest for Telegram (the page shows the same report as a table). Plain words; it says what was compared, not that a forecast «came true».

function day(date: Date | null): string {
  return date ? date.toISOString().slice(0, 10) : '—';
}

function percent(value: number | null): string {
  return value === null ? '—' : `${Math.round(value * 100)}%`;
}

const HORIZON_TITLE: Record<number, string> = {
  1: 'через 1 год',
  2: 'через 2 года',
  3: 'через 3 года',
};

function horizonLines(check: HorizonCheck): string[] {
  const title = HORIZON_TITLE[check.horizon] ?? `горизонт ${check.horizon}`;
  const guess =
    check.thenProbability === null
      ? ''
      : `, оценка модели ${percent(check.thenProbability)}`;
  const lines = [
    `${title}: тогда первым стояло «${check.directionName}» (подгонка ${percent(check.thenFit)}${guess}).`,
  ];

  if (check.verdict === 'held') {
    lines.push(
      `  Сейчас оно по-прежнему первое, подгонка ${percent(check.nowFit)}.`,
    );
  } else if (check.verdict === 'gone') {
    lines.push(
      `  Сейчас его нет в первой пятёрке${check.topNowName ? `; первое — «${check.topNowName}»` : ''}.`,
    );
  } else {
    lines.push(
      `  Сейчас оно ${check.nowRank}-е (подгонка ${percent(check.nowFit)}); первое — «${check.topNowName ?? '—'}».`,
    );
  }

  for (const gap of check.gaps.slice(0, 4)) {
    const now = gap.now === null ? 'нет данных' : `${gap.now}`;

    lines.push(
      `  • ${gap.name}: было ${gap.then}, нужно ${gap.need}, сейчас ${now}${gap.closed ? ' ✅' : ''}`,
    );
  }

  return lines;
}

export function backtestText(report: BacktestReport): string {
  if (!report.ready) {
    return `Сверка прогнозов пока невозможна: ${report.reason ?? 'нет данных'}`;
  }

  const lines = [
    `Сверка прогнозов: тогда ${day(report.thenAt)} → сейчас ${day(report.nowAt)} (${report.days} дн.)`,
    '',
    ...report.horizons.flatMap((check) => [...horizonLines(check), '']),
  ];

  if (report.sprints.items > 0) {
    lines.push(
      `Спринты за это время: сделано ${report.sprints.done} из ${report.sprints.items} пунктов${report.sprints.onGaps > 0 ? `; по пробелам первых мест — ${report.sprints.doneOnGaps} из ${report.sprints.onGaps}` : ''}.`,
    );
  } else {
    lines.push('Спринтов за это время не было.');
  }

  lines.push(
    '',
    'Это сверка, а не оценка точности: первое место могло смениться потому, что вырос ваш профиль или изменился рынок, и это не обязательно ошибка прогноза. Смотрите на закрытые пробелы и на то, помогали ли спринты.',
  );

  return lines.join('\n').trim();
}
