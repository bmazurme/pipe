import {
  DIMENSIONS,
  DIMENSION_TITLES,
  TAXONOMY_VERSION,
  skillsOf,
} from './taxonomy';
import type { SnapshotSkill } from './entities/vector-snapshot.entity';

export interface ProfileRow {
  skillId: string;
  level: number;
  confidence: number;
  evidenceCount: number;
  method: string;
  note: string | null;
}

const LEVEL_NAMES = [
  'нет',
  'знакомство',
  'с подсказками',
  'самостоятельно',
  'глубоко',
  'эксперт',
];

function bar(level: number): string {
  return '▰'.repeat(level) + '▱'.repeat(5 - level);
}

function sure(confidence: number): string {
  if (confidence >= 0.5) return 'надёжно';
  if (confidence >= 0.3) return 'ориентировочно';

  return 'мало данных';
}

export function profileText(rows: ProfileRow[], sources: string[]): string {
  const byId = new Map(rows.map((row) => [row.skillId, row]));
  const lines = [`Профиль навыков (список v${TAXONOMY_VERSION}).`];

  for (const dimension of DIMENSIONS) {
    lines.push('', DIMENSION_TITLES[dimension]);

    const known = skillsOf(dimension).filter((skill) => byId.has(skill.id));

    if (known.length === 0) {
      lines.push(
        dimension === 'technical'
          ? '— пока нет данных: укажите аккаунт GitHub (/vector_github логин)'
          : '— пока нет ответов: по следам в коде это не определить, нужны ваши ответы на вопросы в Telegram (/vector_ask)',
      );
      continue;
    }

    for (const skill of known) {
      const row = byId.get(skill.id)!;

      lines.push(
        `${bar(row.level)} ${skill.name} — ${LEVEL_NAMES[row.level]} (${sure(row.confidence)}, свидетельств: ${row.evidenceCount})${row.note ? `\n   ${row.note}` : ''}`,
      );
    }
  }

  lines.push('', `Источники: ${sources.join(', ') || 'нет'}.`);

  return lines.join('\n');
}

/** What changed against the previous snapshot: new skills and level moves. Empty when nothing moved. */
export function diffText(
  before: SnapshotSkill[],
  after: SnapshotSkill[],
  nameOf: (id: string) => string,
): string[] {
  const was = new Map(before.map((skill) => [skill.id, skill.level]));
  const lines: string[] = [];

  for (const skill of after) {
    const previous = was.get(skill.id);

    if (previous === undefined)
      lines.push(`+ ${nameOf(skill.id)}: ${skill.level}`);
    else if (previous !== skill.level)
      lines.push(
        `${skill.level > previous ? '↑' : '↓'} ${nameOf(skill.id)}: ${previous} → ${skill.level}`,
      );
  }

  return lines;
}
