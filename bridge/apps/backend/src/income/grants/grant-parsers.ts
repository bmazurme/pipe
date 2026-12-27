// Parsers of the grant sources (INCOME-PLAN.md §12: grants are only collected and handed to the owner — he analyses and decides). Pure: the service
// fetches, these read. Each returns what it found; a page whose shape changed returns nothing, and the service says so (a source that finds nothing on
// a page that used to have something is a broken source, not «no grants»).

export interface GrantItem {
  /** Stable within the source: the same call is the same row on every read. */
  externalId: string;
  title: string;
  url: string;
  /** Who can apply, how much — as the source says it. */
  summary: string;
  /** The source's own words about the state («Приём заявок завершён.», «Closing date: …»). */
  status: string;
  isOpen: boolean;
  deadline: Date | null;
}

const MONTHS: Record<string, number> = {
  january: 0,
  february: 1,
  march: 2,
  april: 3,
  may: 4,
  june: 5,
  july: 6,
  august: 7,
  september: 8,
  october: 9,
  november: 10,
  december: 11,
};

const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&quot;': '"',
  '&#039;': "'",
  '&laquo;': '«',
  '&raquo;': '»',
  '&ndash;': '–',
  '&mdash;': '—',
};

// Plain text of a piece of a page — for reading facts out of it, never shown as HTML. Whatever is left of markup after stripping (a script block
// with an odd end tag, an entity that decodes to a bracket) cannot survive: every «<» and «>» is dropped at the end, so the result holds no tag.
export function textOf(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(
      /&[a-z#0-9]+;/gi,
      (entity) => ENTITIES[entity.toLowerCase()] ?? ' ',
    )
    .replace(/[<>]/g, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

/** «January 3rd 2027», «January 3, 2027» → a UTC date; null when there is none. */
export function englishDate(text: string): Date | null {
  const match =
    /(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})\s?(?:st|nd|rd|th)?,?\s+(\d{4})/i.exec(
      text,
    );

  if (!match) return null;

  return new Date(
    Date.UTC(
      Number(match[3]),
      MONTHS[match[1].toLowerCase()],
      Number(match[2]),
    ),
  );
}

const RU_MONTHS = [
  'январ',
  'феврал',
  'март',
  'апрел',
  'ма',
  'июн',
  'июл',
  'август',
  'сентябр',
  'октябр',
  'ноябр',
  'декабр',
];

/** «до 30.03.2027», «по 30.03.2027», «до 10:00 (мск) 26 октября 2026 г.» → a UTC date; null when there is none. */
export function russianDeadline(text: string): Date | null {
  const after = /(?:до|по)\s+([^\n]{0,60})/i.exec(text)?.[1];

  if (!after) return null;

  const numeric = /(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(after);

  if (numeric)
    return new Date(
      Date.UTC(Number(numeric[3]), Number(numeric[2]) - 1, Number(numeric[1])),
    );

  const words = /(\d{1,2})\s+([а-яё]+)\s+(\d{4})/i.exec(after);

  if (!words) return null;

  // «мая» starts with «ма» but so does «марта»: the longest stem that fits wins.
  const month = RU_MONTHS.map((stem, index) => ({ stem, index }))
    .filter(({ stem }) => words[2].toLowerCase().startsWith(stem))
    .sort((a, b) => b.stem.length - a.stem.length)[0];

  return month
    ? new Date(Date.UTC(Number(words[3]), month.index, Number(words[1])))
    : null;
}

const iso = (date: Date) => date.toISOString().slice(0, 10);

// NLnet: one open call at a time, «Next deadline: January 3rd 2027 12:00 CET» on the proposal page, and the funds it is for in the form's select.
export function parseNlnetPropose(
  html: string,
  url: string,
  now: Date,
): GrantItem[] {
  const text = textOf(html);
  const line = /deadline:?\s*([^\n]{0,80})/i.exec(text);
  const deadline = line ? englishDate(line[1]) : null;

  if (!deadline) return [];

  const funds = [
    ...html.matchAll(/<option[^>]*value="([A-Za-z]+_Fund)"[^>]*>([^<]+)</g),
  ].map((m) => m[2].trim());

  return [nlnetItem(deadline, funds, url, now, line?.[1].trim() ?? '')];
}

// The same call from the news feed («Apply for funding before January 3rd 2027») — the pool's second way to the same fact.
export function parseNlnetFeed(xml: string, now: Date): GrantItem[] {
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, 30);

  for (const [, entry] of entries) {
    const title =
      /<title[^>]*>([\s\S]*?)<\/title>/.exec(entry)?.[1].trim() ?? '';

    if (!/apply for funding/i.test(title)) continue;

    const deadline = englishDate(title);

    if (!deadline) continue;

    const href = /<link[^>]*href="([^"]+)"/.exec(entry)?.[1] ?? '/propose/';

    return [
      nlnetItem(
        deadline,
        [],
        new URL(href, 'https://nlnet.nl').toString(),
        now,
        title,
      ),
    ];
  }

  return [];
}

function nlnetItem(
  deadline: Date,
  funds: string[],
  url: string,
  now: Date,
  status: string,
): GrantItem {
  return {
    externalId: `call:${iso(deadline)}`,
    title: `NLnet: приём заявок до ${deadline.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`,
    url,
    summary:
      funds.length > 0
        ? `Фонды: ${funds.join(', ')}. Условия — на странице.`
        : 'Условия — на странице.',
    status,
    isOpen: deadline.getTime() >= now.getTime() - 24 * 3_600_000,
    deadline,
  };
}

// NGI open calls: an accordion, one panel per call, «Opening date:» and «Closing date:» inside.
export function parseNgiCalls(
  html: string,
  url: string,
  now: Date,
): GrantItem[] {
  const panels = html.split(/<span class="vc_tta-title-text">/).slice(1);
  const items: GrantItem[] = [];

  for (const panel of panels) {
    const title = textOf(panel.slice(0, panel.indexOf('</span>')));
    const body = textOf(panel);
    const closing = /Closing date:\s*([^\n]+)/i.exec(body)?.[1].trim();

    if (!title || !closing) continue;

    const opening = englishDate(
      /Opening date:\s*([^\n]+)/i.exec(body)?.[1] ?? '',
    );
    let deadline = englishDate(closing);

    // The page once said a call opening in November 2026 closes in January 2026: a date before the opening is not believed (shown as the page says it).
    if (deadline && opening && deadline < opening) deadline = null;

    items.push({
      externalId: title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 120),
      title: `NGI: ${title}`,
      url,
      summary: `Открытие: ${opening ? iso(opening) : 'не указано'}. Закрытие: ${closing}`,
      status: `Closing date: ${closing}`,
      isOpen: deadline
        ? deadline.getTime() >= now.getTime() - 24 * 3_600_000
        : !/closed/i.test(closing),
      deadline,
    });
  }

  return items;
}

// ФАСИЕ: a program page has a table of its competitions. The columns differ between programs («Конкурс | Основные условия | Текущий статус», or with
// «Цель» between), so they are found by the header row, not by position.
export function parseFasieProgram(
  html: string,
  url: string,
  program: string,
  now: Date,
): GrantItem[] {
  const at = html.indexOf('Текущий статус');

  if (at === -1) return [];

  const table = html.slice(
    html.lastIndexOf('<table', at),
    html.indexOf('</table>', at),
  );
  const rows = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((cell) =>
      textOf(cell[1]).replace(/\s+/g, ' ').trim(),
    ),
  );
  const header = rows.find((cells) => cells.includes('Текущий статус'));

  if (!header) return [];

  const column = (title: string) =>
    header.findIndex((cell) => cell.startsWith(title));
  const statusAt = column('Текущий статус');
  const conditionsAt = column('Основные условия');
  const goalAt = column('Цель');

  return rows
    .filter((cells) => cells !== header && cells.length > statusAt && cells[0])
    .map((cells) => {
      const status = cells[statusAt];
      const deadline = russianDeadline(status);
      const finished = /заверш|окончен|закрыт|не провод/i.test(status);

      return {
        externalId: `${program}:${cells[0].toLowerCase()}`.slice(0, 120),
        title: `ФАСИЕ — ${cells[0]}`,
        url,
        summary: [
          goalAt >= 0 ? cells[goalAt] : '',
          conditionsAt >= 0 ? cells[conditionsAt] : '',
        ]
          .filter(Boolean)
          .join(' '),
        status,
        isOpen:
          !finished &&
          (deadline
            ? deadline.getTime() >= now.getTime() - 24 * 3_600_000
            : true),
        deadline,
      };
    });
}
