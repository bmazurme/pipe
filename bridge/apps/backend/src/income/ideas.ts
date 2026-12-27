// The prompts that ask for startup ideas and the parsing of the answers (pure). The prompt is built with the real words; IncomeLlmService anonymises
// the whole of it before it leaves.

export interface IdeaDraft {
  title: string;
  problem: string;
  audience: string;
  whyOwner: string;
  firstStep: string;
  validation: string;
  revenue: string;
  effortHours: number | null;
}

export interface IdeasPromptInput {
  profile: string;
  notes: string[];
  liked: string[];
  disliked: Array<{ title: string; note: string | null }>;
  known: string[];
  count: number;
  hoursPerWeek: number;
  /** Aggregates of the job boards (stage 6); empty = no data yet. */
  market?: string;
}

const FORMAT = `Ответ — только JSON-массив, без текста до и после:
[{"title": "коротко, до 80 знаков", "problem": "какую проблему решает", "audience": "кто платит", "whyOwner": "почему именно он: какие навыки и активы уже есть", "firstStep": "первый шаг, который укладывается в его недельное время", "validation": "как за неделю проверить, что это кому-то нужно (без кода)", "revenue": "как и сколько примерно можно зарабатывать", "effortHours": число часов до первой версии, которую можно продать}]`;

const list = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

export function ideasPrompt(input: IdeasPromptInput): string {
  const parts = [
    'Ты помогаешь инженеру-одиночке найти, на чём заработать: стартап, продукт или услугу на стыке его навыков и того, что у него уже есть.',
    '',
    'Профиль:',
    input.profile,
  ];

  if (input.notes.length > 0)
    parts.push('', 'Его правила (соблюдай их):', list(input.notes));
  if (input.liked.length > 0)
    parts.push('', 'Ему понравились идеи:', list(input.liked));
  if (input.disliked.length > 0) {
    parts.push(
      '',
      'Не понравились (не предлагай похожее):',
      list(
        input.disliked.map((d) =>
          d.note ? `${d.title} — ${d.note}` : d.title,
        ),
      ),
    );
  }
  if (input.known.length > 0)
    parts.push('', 'Уже предлагались (не повторяй):', list(input.known));
  if (input.market) {
    parts.push(
      '',
      'Что сейчас на рынке (учитывай как фон, не как цель):',
      input.market,
    );
  }

  parts.push(
    '',
    `Предложи ${input.count} разных идей. Реалистично для одного человека с ${input.hoursPerWeek} ч в неделю; опирайся на то, что у него уже есть; без общих мест («сделать SaaS», «открыть курсы» без конкретики). Пиши по-русски.`,
    '',
    FORMAT,
  );

  return parts.join('\n');
}

export function developPrompt(input: {
  profile: string;
  notes: string[];
  idea: IdeaDraft;
  note: string | null;
  hoursPerWeek: number;
}): string {
  const idea = input.idea;
  const parts = [
    'Ты помогаешь инженеру-одиночке довести идею до дела. Вот идея, которую он хочет развить:',
    `Название: ${idea.title}`,
    `Проблема: ${idea.problem}`,
    `Для кого: ${idea.audience}`,
    `Почему он: ${idea.whyOwner}`,
    `Первый шаг: ${idea.firstStep}`,
    `Проверка спроса: ${idea.validation}`,
    `Доход: ${idea.revenue}`,
    '',
    'Профиль:',
    input.profile,
  ];

  if (input.notes.length > 0)
    parts.push('', 'Его правила (соблюдай их):', list(input.notes));
  if (input.note) parts.push('', `Что он просит изменить: ${input.note}`);

  parts.push(
    '',
    `Дай следующую, более конкретную версию этой идеи: уточни, для кого именно, что продаётся, по какой цене, первый шаг на ${input.hoursPerWeek} ч и проверку спроса за неделю. Одна идея. Пиши по-русски.`,
    '',
    FORMAT,
  );

  return parts.join('\n');
}

const MAX = { title: 200, text: 3000 };

const str = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

// The ideas of an answer: a JSON array somewhere in the text, entries without a title or a problem dropped, texts cut to size. null = nothing usable
// (the next model of the pool is asked).
export function parseIdeas(text: string, max: number): IdeaDraft[] | null {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');

  if (start === -1 || end <= start) return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  if (!Array.isArray(parsed)) return null;

  const ideas: IdeaDraft[] = [];

  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) continue;

    const e = entry as Record<string, unknown>;
    const title = str(e.title, MAX.title);
    const problem = str(e.problem, MAX.text);

    if (!title || !problem) continue;

    const hours =
      typeof e.effortHours === 'string' ? Number(e.effortHours) : e.effortHours;

    ideas.push({
      title,
      problem,
      audience: str(e.audience, MAX.text),
      whyOwner: str(e.whyOwner, MAX.text),
      firstStep: str(e.firstStep, MAX.text),
      validation: str(e.validation, MAX.text),
      revenue: str(e.revenue, MAX.text),
      effortHours:
        typeof hours === 'number' &&
        Number.isFinite(hours) &&
        hours > 0 &&
        hours <= 10_000
          ? Math.round(hours)
          : null,
    });

    if (ideas.length >= max) break;
  }

  return ideas.length > 0 ? ideas : null;
}
