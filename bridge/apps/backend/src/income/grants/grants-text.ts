import type { IncomeGrant } from '../entities/income-grant.entity';

// The grants' messages in Telegram. Information, not advice: the module does not judge a call — the owner does.

const day = (date: string | null) =>
  date
    ? new Date(`${date}T00:00:00Z`).toLocaleDateString('ru-RU', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : null;

export function openedText(
  grants: Array<Pick<IncomeGrant, 'title' | 'deadline' | 'url' | 'summary'>>,
): string {
  return [
    `🎓 Доход · гранты: открыт приём (${grants.length})`,
    '',
    ...grants.flatMap((grant) => [
      `• ${grant.title}${grant.deadline ? ` — до ${day(grant.deadline)}` : ''}`,
      `  ${grant.summary.slice(0, 300)}`,
      `  ${grant.url}`,
    ]),
    '',
    'ЧТО СДЕЛАТЬ: решаете вы — условия по ссылке. Если интересно, отметьте на странице Доход → Гранты «Интересно»: напомню за неделю и за день до срока.',
  ].join('\n');
}

export function reminderText(
  grant: Pick<IncomeGrant, 'title' | 'deadline' | 'url'>,
  daysLeft: number,
): string {
  return [
    `⏰ Доход · грант: ${daysLeft <= 1 ? 'завтра' : `через ${daysLeft} дн.`} заканчивается приём — ${grant.title} (до ${day(grant.deadline)})`,
    grant.url,
    '',
    'ЧТО СДЕЛАТЬ: если подаёте — проверьте заявку сегодня. Не подаёте — снимите «Интересно» на странице Доход → Гранты, напоминаний больше не будет.',
  ].join('\n');
}

export function sourceDownText(
  name: string,
  homepage: string,
  since: Date | null,
  error: string,
): string {
  return [
    `⚠️ Доход · гранты: источник «${name}» не читается ${since ? `с ${since.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} (МСК)` : 'ни разу'} — ${error}`,
    '',
    'Остальные источники работают; гранты этого источника не обновляются.',
    '',
    `ЧТО СДЕЛАТЬ: 1) откройте ${homepage} в браузере — если сайт не открывается, ждите, проверка повторяется сама; 2) если открывается, но модуль пишет «на странице ничего не найдено», сайт поменял вёрстку — нужен PR с правкой разбора (bridge/apps/backend/src/income/grants/grant-parsers.ts); 3) статус — Доход → Гранты.`,
  ].join('\n');
}

export function sourceBackText(name: string): string {
  return `✅ Доход · гранты: источник «${name}» снова читается.\n\nЧТО СДЕЛАТЬ: ничего.`;
}
