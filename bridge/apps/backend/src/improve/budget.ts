// The weekly budget of Improve: what the owner is willing to spend on its runs in 7 days, and what happens at 80 % and at 100 %. Pure: the service reads
// the spend, the loop's state and the dates, this decides. The figure is the Claude CLI's own (API-price equivalent, a floor: a job that reported no cost
// counts for nothing), so the budget is a brake on a runaway, not an invoice.

export const WARN_AT = 0.8;
export const WEEK_MS = 7 * 24 * 3_600_000;

export type BudgetAction =
  | { action: 'none' }
  | { action: 'warn' }
  | { action: 'pause' }
  | { action: 'resume'; why: 'below' | 'off' };

export interface BudgetInput {
  /** USD for 7 days; 0 (or less) = no budget. */
  budgetUsd: number;
  /** What the last 7 days of Improve jobs cost. */
  spentUsd: number;
  now: Date;
  /** When the owner was last warned at 80 %. */
  warnedAt: Date | null;
  /** When the budget last paused the automation; cleared when it resumed it. */
  pausedAt: Date | null;
  loop: { paused: boolean; pausedBy: string | null };
}

export function decideBudget(input: BudgetInput): BudgetAction {
  const { budgetUsd, spentUsd, now, warnedAt, pausedAt, loop } = input;
  const pausedByBudget = loop.paused && loop.pausedBy === 'budget';

  // The budget was switched off (or set to 0) while it was holding the automation: it lets go.
  if (!(budgetUsd > 0)) {
    return pausedByBudget
      ? { action: 'resume', why: 'off' }
      : { action: 'none' };
  }

  const share = spentUsd / budgetUsd;

  // The week rolled on (old runs left the window) or the budget was raised: the automation it stopped goes on by itself. A pause by anyone else is not its to lift.
  if (pausedByBudget) {
    return share < 1 ? { action: 'resume', why: 'below' } : { action: 'none' };
  }

  if (share >= 1) {
    // Someone else already stopped it — nothing to add. And an owner who resumed by hand while the spend is still over the budget decided it: not stopped again for a week.
    if (loop.paused) return { action: 'none' };
    if (pausedAt && now.getTime() - pausedAt.getTime() < WEEK_MS) {
      return { action: 'none' };
    }

    return { action: 'pause' };
  }

  if (
    share >= WARN_AT &&
    (!warnedAt || now.getTime() - warnedAt.getTime() >= WEEK_MS)
  ) {
    return { action: 'warn' };
  }

  return { action: 'none' };
}

const usd = (value: number) => `$${value.toFixed(value < 10 ? 2 : 0)}`;
const percent = (spent: number, budget: number) =>
  `${Math.round((spent / budget) * 100)} %`;

export function warnMessage(spentUsd: number, budgetUsd: number): string {
  return [
    `⚠️ Improve: за 7 дней потрачено ${usd(spentUsd)} из недельного бюджета ${usd(budgetUsd)} (${percent(spentUsd, budgetUsd)}).`,
    `Когда расход дойдёт до ${usd(budgetUsd)}, автоматика встанет на паузу сама (ручные запуски и слияние PR работают).`,
    '',
    'ЧТО СДЕЛАТЬ:',
    '1. Посмотреть, на что уходит: Improve → Качество → «Расход на запуски» (модели, «впустую», самые дорогие запуски).',
    '2. Если трата оправдана — поднять бюджет: Improve → Расписания → «Недельный бюджет». Если нет — ничего, пауза включится сама.',
  ].join('\n');
}

export function pauseMessage(spentUsd: number, budgetUsd: number): string {
  return [
    `⏸ Improve: недельный бюджет исчерпан — ${usd(spentUsd)} из ${usd(budgetUsd)} за 7 дней. Автоматика на паузе: новые анализы, запуски по расписанию, автозапуск и работа с открытыми PR не стартуют.`,
    '',
    'ЧТО СДЕЛАТЬ:',
    '1. Посмотреть, куда ушли деньги: Improve → Качество → «Расход на запуски».',
    '2. Ничего не делать — пауза снимется сама, когда старые запуски выйдут из окна 7 дней и расход упадёт ниже бюджета.',
    '3. Или поднять бюджет: Improve → Расписания → «Недельный бюджет» (пауза снимется при следующей проверке, до 30 минут).',
    '4. Или снять паузу сразу: /resume в Telegram — бюджет не остановит автоматику повторно в течение 7 дней.',
  ].join('\n');
}

export function resumeMessage(
  why: 'below' | 'off',
  spentUsd: number,
  budgetUsd: number,
): string {
  return why === 'off'
    ? '▶️ Improve: недельный бюджет выключен — автоматика, которую он остановил, продолжает работу.\n\nЧТО СДЕЛАТЬ: ничего.'
    : `▶️ Improve: расход за 7 дней ${usd(spentUsd)} — ниже бюджета ${usd(budgetUsd)}, автоматика продолжает работу.\n\nЧТО СДЕЛАТЬ: ничего.`;
}
