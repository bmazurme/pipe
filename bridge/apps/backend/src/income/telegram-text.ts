import type { IncomeIdea } from './entities/income-idea.entity';
import type { AskOutcome } from './income-llm.service';

// The Income module's messages in Telegram (stage 4). Plain text (the bot sends no parse_mode): titles come from a model.

// Telegram refuses a message over 4096 characters.
const MAX_TEXT = 3900;

const TRIGGER_TITLES = {
  schedule: 'по расписанию',
  manual: 'по запросу',
  develop: 'развитие',
} as const;

export function ideaText(
  idea: Pick<
    IncomeIdea,
    | 'title'
    | 'problem'
    | 'audience'
    | 'whyOwner'
    | 'firstStep'
    | 'validation'
    | 'revenue'
    | 'effortHours'
    | 'iteration'
    | 'model'
  >,
): string {
  const field = (label: string, text: string) =>
    text ? [`${label}: ${text}`] : [];
  const text = [
    `💡 ${idea.title}${idea.iteration > 1 ? ` (версия ${idea.iteration})` : ''}`,
    '',
    ...field('Проблема', idea.problem),
    ...field('Для кого', idea.audience),
    ...field('Почему вы', idea.whyOwner),
    ...field('Первый шаг', idea.firstStep),
    ...field('Проверка спроса за неделю', idea.validation),
    ...field('Доход', idea.revenue),
    `${idea.effortHours !== null ? `≈ ${idea.effortHours} ч до первой версии · ` : ''}${idea.model}`,
    '',
    'Ответьте на это сообщение — комментарий к идее учту в следующих.',
  ].join('\n');

  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

export function ideaButtons(id: number) {
  return [
    [
      { text: '👍', callback_data: `inc:l:${id}` },
      { text: '👎', callback_data: `inc:d:${id}` },
    ],
    [
      { text: 'Развить', callback_data: `inc:v:${id}` },
      { text: 'Скрыть', callback_data: `inc:h:${id}` },
    ],
  ];
}

export function summaryText(
  count: number,
  model: string,
  trigger: keyof typeof TRIGGER_TITLES,
): string {
  return [
    `💡 Доход: ${count} ${count === 1 ? 'новая идея' : 'новых идей'} (${model}, ${TRIGGER_TITLES[trigger]})`,
    '',
    'ЧТО СДЕЛАТЬ: отметьте 👍/👎 под каждой; «Развить» даст следующую, более конкретную версию. Ответ на идею — комментарий к ней; ответ на это сообщение — новое правило для модуля (Доход → Контекст).',
  ].join('\n');
}

const ADVICE: Record<
  Extract<AskOutcome<unknown>, { ok: false }>['reason'],
  string
> = {
  budget:
    'поднимите лимит: /income_budget <число> (или Доход → Настройки), либо подождите понедельника; затем /income_ideas.',
  anonymize:
    'добавьте в словарь (Доход → Словарь) написание, которое осталось в профиле или правилах; проверьте Доход → Профиль → «Что увидит модель»; затем /income_ideas.',
  models:
    'проверьте, что хотя бы один воркер онлайн и берёт чат (Worker → Worker’ы), и что в пуле моделей (Доход → Настройки) их несколько; затем /income_ideas.',
  owner:
    'войдите в bridge под владельцем (переменная EMAILS), затем /income_ideas.',
};

export function failureText(
  what: string,
  outcome: Extract<AskOutcome<unknown>, { ok: false }>,
): string {
  return [
    `⚠️ Доход: ${what} — ${outcome.status}`,
    '',
    `ЧТО СДЕЛАТЬ: ${ADVICE[outcome.reason]}`,
  ].join('\n');
}
