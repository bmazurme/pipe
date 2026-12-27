import type { AssetKind } from './entities/income-asset.entity';
import type { OwnerProfile } from './profile-sources';

// The profile as the models of the later stages will read it — one plain Russian text. Built from the first source of the pool that answered, the
// owner's own words and the list of assets; anonymised by the caller (IncomeProfileService), never here.

const KIND_TITLES: Record<AssetKind, string> = {
  project: 'проект',
  product: 'продукт',
  model: 'модели/CAD',
  service: 'услуга',
  content: 'контент',
  other: 'другое',
};

const pct = (share: number) => `${Math.round(share * 100)}%`;

export interface ProfileTextInput {
  /** The source the profile came from, and the profile; null = none answered. */
  source: { name: string; profile: OwnerProfile } | null;
  ownText: string;
  hoursPerWeek: number;
  assets: Array<{
    name: string;
    kind: AssetKind;
    description: string;
    url: string | null;
  }>;
}

export function profileText(input: ProfileTextInput): string {
  const parts: string[] = [];

  if (input.source && input.source.profile.skills.length > 0) {
    const { name, profile } = input.source;
    const skills = [...profile.skills].sort(
      (a, b) => b.level - a.level || b.confidence - a.confidence,
    );

    parts.push(
      `Навыки (источник: ${name}${profile.updatedAt ? `, обновлено ${profile.updatedAt.toISOString().slice(0, 10)}` : ''}; уровень 0–5):`,
      ...skills.map(
        (skill) =>
          `- ${skill.name} (${skill.area}): ${skill.level}, уверенность ${pct(skill.confidence)}`,
      ),
    );

    if (profile.directions.length > 0) {
      parts.push(
        '',
        `Направления, которые ${name} считает подходящими:`,
        ...profile.directions.map((direction) => {
          const demand =
            direction.demand === null
              ? 'спрос не измерен'
              : `спрос ${pct(direction.demand)}`;
          const trend =
            direction.momentum === null
              ? ''
              : `, тренд ${direction.momentum >= 0 ? '+' : ''}${pct(direction.momentum)}`;

          return `- через ${direction.horizonYears} г.: ${direction.name} — соответствие ${pct(direction.fit)}, ${demand}${trend}`;
        }),
      );
    }
  } else {
    parts.push('Навыки: источник профиля не ответил или профиля ещё нет.');
  }

  const own = input.ownText.trim();

  parts.push('', 'О себе (словами владельца):', own || '(не заполнено)');
  parts.push('', `Время на новое: ${input.hoursPerWeek} ч в неделю.`);

  const active = input.assets.filter(Boolean);

  if (active.length > 0) {
    parts.push(
      '',
      'Что уже есть (активы):',
      ...active.map(
        (asset) =>
          `- ${asset.name} (${KIND_TITLES[asset.kind]})${asset.description ? `: ${asset.description}` : ''}${asset.url ? ` [${asset.url}]` : ''}`,
      ),
    );
  }

  return parts.join('\n');
}
