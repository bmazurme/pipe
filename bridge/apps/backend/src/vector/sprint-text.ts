import type { Target } from './sprint-pick';
import { WEEKDAY_TITLES } from './week';
import { findSkill } from './taxonomy';

// What the owner reads about a sprint. Pure.

export interface ItemView {
  id: number;
  position: number;
  kind: string;
  skillId: string;
  title: string;
  url: string | null;
  minutes: number;
  why: string | null;
  feedback: number | null;
  doneAt: Date | null;
}

const MAX_CHARS = 3900;
const KIND_LABEL: Record<string, string> = {
  article: '📖 статья',
  repo: '💻 репозиторий',
  practice: '🛠 практика',
};
const skillName = (id: string): string => findSkill(id)?.name ?? id;

export function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  if (hours === 0) return `${rest} мин`;

  return rest === 0 ? `${hours} ч` : `${hours} ч ${rest} мин`;
}

/** Why the skill is in the sprint, in the owner's terms: where they are, what is asked, by which directions. */
export function whyText(target: Target): string {
  const where =
    target.have === null
      ? 'уровень мал'
      : target.need === null
        ? `у вас ${target.have}`
        : `у вас ${target.have}, нужно ${target.need}`;

  return `${skillName(target.skillId)}: ${where}${target.directions.length > 0 ? ` — для «${target.directions.slice(0, 2).join('», «')}»` : ''}`;
}

/** The practice item of a sprint: made by the module itself from the skill's description, one hour, the result is a thing the owner can show. */
export function practiceOf(target: Target): { title: string; minutes: number } {
  const skill = findSkill(target.skillId);

  return {
    title: `Практика: ${skillName(target.skillId)} — час на небольшой законченный кусок (${skill?.about ?? 'по теме навыка'}). Результат — то, что можно показать: заметка, схема, код или разбор реального случая.`,
    minutes: 60,
  };
}

export function sprintText(
  items: ItemView[],
  week: string,
  notes: string[] = [],
): string {
  const total = items.reduce((sum, item) => sum + item.minutes, 0);
  const skills = [...new Set(items.map((item) => skillName(item.skillId)))];
  const out = [
    `Vector: спринт недели ${week} (около ${duration(total)})`,
    skills.length > 0 ? `Закрываем разрывы: ${skills.join(', ')}.` : '',
    '',
  ];

  for (const item of items) {
    out.push(
      `${item.position}. ${KIND_LABEL[item.kind] ?? item.kind} · ${duration(item.minutes)}${item.doneAt ? ' · ✅ сделано' : ''}`,
    );
    out.push(`   ${item.title}`);

    if (item.why) out.push(`   Зачем: ${item.why}`);
    if (item.url) out.push(`   ${item.url}`);

    out.push('');
  }

  out.push(
    'Кнопки: 👍/👎 — больше или меньше такого; ✅ — сделано; 🛠 — создать для практики приватный репозиторий (спрошу подтверждение). Итоги придут в воскресенье.',
    ...notes,
  );

  const text = out.join('\n').trim();

  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text;
}

/**
 * One row per item, as numbered in the text: «👍 1  👎 1  ✅ 1». The press comes back as `vsp:up|down|done:<id>`. The practice item has a fourth button, «🛠»:
 * it asks for a repository for the project (`vrp:ask:<id>` — nothing is made until the owner confirms the question that follows).
 */
export function sprintKeyboard(
  items: ItemView[],
): Array<Array<{ text: string; callback_data: string }>> {
  return items.map((item) => [
    { text: `👍 ${item.position}`, callback_data: `vsp:up:${item.id}` },
    { text: `👎 ${item.position}`, callback_data: `vsp:down:${item.id}` },
    { text: `✅ ${item.position}`, callback_data: `vsp:done:${item.id}` },
    ...(item.kind === 'practice'
      ? [{ text: `🛠 ${item.position}`, callback_data: `vrp:ask:${item.id}` }]
      : []),
  ]);
}

export function summaryText(
  items: ItemView[],
  week: string,
  next: { weekday: number; hour: number },
): string {
  const done = items.filter((item) => item.doneAt);
  const open = items.filter((item) => !item.doneAt);
  const minutes = done.reduce((sum, item) => sum + item.minutes, 0);
  const out = [
    `Vector: итоги недели ${week} — сделано ${done.length} из ${items.length}${done.length > 0 ? ` (около ${duration(minutes)})` : ''}.`,
  ];

  if (open.length > 0) {
    out.push(
      'Не сделано:',
      ...open.map((item) => `• ${item.title.slice(0, 90)}`),
    );
    out.push(
      'Если пункты не подходят — поставьте 👎 в сообщении со спринтом: следующие подборки это учтут.',
    );
  } else {
    out.push('Всё сделано — отличная неделя.');
  }

  out.push(
    `Следующий спринт — в ${WEEKDAY_TITLES[next.weekday] ?? 'понедельник'} в ${String(next.hour).padStart(2, '0')}:00.`,
  );

  return out.join('\n');
}

export interface WeekStat {
  week: string;
  items: ItemView[];
}

/** The measure of whether sprints help: how much of what was offered was done, and how the owner reacted. */
export function statsText(weeks: WeekStat[]): string {
  if (weeks.length === 0) return 'Спринтов ещё не было.';

  const all = weeks.flatMap((entry) => entry.items);
  const done = all.filter((item) => item.doneAt).length;
  const up = all.filter((item) => item.feedback === 1).length;
  const down = all.filter((item) => item.feedback === -1).length;
  const perWeek = weeks
    .map(
      (entry) =>
        `${entry.week}: ${entry.items.filter((item) => item.doneAt).length}/${entry.items.length}`,
    )
    .join(' · ');

  return [
    `За последние ${weeks.length} нед.: сделано ${done} из ${all.length} (${all.length > 0 ? Math.round((done / all.length) * 100) : 0}%), 👍 ${up}, 👎 ${down}.`,
    perWeek,
  ].join('\n');
}
