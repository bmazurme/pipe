import type { Direction } from './directions';

// The directions the owner says they are interested in. The module cannot know that from the profile, so it asks once, with buttons, right after the first
// forecast; the marked ones are lifted a little in the ranking (a nudge, not a verdict — fit and demand still decide) and shown with a ★. Pure.

export const INTEREST_BONUS = 0.08;

export function toggleInterest(
  current: readonly string[],
  id: string,
): string[] {
  return current.includes(id)
    ? current.filter((entry) => entry !== id)
    : [...current, id];
}

/** Two directions a row, then «Готово». The press comes back as `vdr:t:<id>` / `vdr:ok`. */
export function interestKeyboard(
  directions: readonly Pick<Direction, 'id' | 'name'>[],
): Array<Array<{ text: string; callback_data: string }>> {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];

  for (let i = 0; i < directions.length; i += 2) {
    rows.push(
      directions.slice(i, i + 2).map((direction) => ({
        text: direction.name,
        callback_data: `vdr:t:${direction.id}`,
      })),
    );
  }

  rows.push([{ text: 'Готово', callback_data: 'vdr:ok' }]);

  return rows;
}

export function interestText(
  selected: string[],
  names: Map<string, string>,
): string {
  return [
    'Vector: какие из этих направлений вам интересны?',
    'Нажмите на нужные (повторное нажатие снимает отметку), потом «Готово». Отмеченные поднимутся в прогнозе чуть выше при прочих равных; подгонять под них оценку навыков я не буду. Если ничего не интересно — просто «Готово».',
    selected.length > 0
      ? `Сейчас отмечено: ${selected.map((id) => names.get(id) ?? id).join(', ')}.`
      : 'Сейчас ничего не отмечено.',
  ].join('\n\n');
}
