import type { HabrTopic } from './habr-defaults';
import type { Scored } from './habr-score';

const PREVIEW_CHARS = 170;
const TELEGRAM_LIMIT = 4000;

function shorten(text: string, max: number): string {
  if (text.length <= max) return text;

  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');

  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—]+$/, '')}…`;
}

export function dateLabel(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'long',
      timeZone,
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Plain text (the bot sends no parse_mode): a numbered list, each with its topics, the author, a short preview and the link. */
export function formatDigest(
  picked: Scored[],
  topics: HabrTopic[],
  now: Date,
  timeZone: string,
): string {
  const label = new Map(topics.map((topic) => [topic.key, topic.label]));
  const lines = [`📰 Хабр — подборка на ${dateLabel(now, timeZone)}`, ''];

  picked.forEach((entry, index) => {
    const { item } = entry;
    const labels = entry.topics
      .slice(0, 2)
      .map((key) => label.get(key) ?? key)
      .join(' · ');
    const meta = [labels, item.author].filter(Boolean).join(' — ');

    lines.push(`${index + 1}. ${item.title}`);
    if (meta) lines.push(meta);
    if (item.preview) lines.push(shorten(item.preview, PREVIEW_CHARS));
    if (entry.rating?.why) lines.push(`💡 ${entry.rating.why}`);
    lines.push(item.link, '');
  });

  return lines.join('\n').trim().slice(0, TELEGRAM_LIMIT);
}

/** One row per article, as numbered in the text: «👍 1  👎 2…». The press comes back as `habr:up:<id>` / `habr:down:<id>` (HabrService.feedbackCallback). */
export function digestKeyboard(
  picked: Scored[],
): { text: string; callback_data: string }[][] {
  return picked.map((entry, index) => [
    { text: `👍 ${index + 1}`, callback_data: `habr:up:${entry.item.id}` },
    { text: `👎 ${index + 1}`, callback_data: `habr:down:${entry.item.id}` },
  ]);
}
