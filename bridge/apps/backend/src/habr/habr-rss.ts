// Habr's RSS (https://habr.com/ru/rss/articles/?fl=ru, …/hubs/<hub>/articles/, …/articles/top/daily/): what a feed gives per article is a title, a link,
// a date, the author, up to 10 tags and the preview (an <img> and the first paragraph, as HTML). There is no rating, comment count or reading time in it.
export interface HabrItem {
  id: number;
  title: string;
  link: string;
  author: string | null;
  tags: string[];
  preview: string;
  publishedAt: Date;
}

const MAX_DESCRIPTION_CHARS = 20_000;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  laquo: '«',
  raquo: '»',
  mdash: '—',
  ndash: '–',
  hellip: '…',
};

export function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (whole, body: string) => {
      if (body[0] === '#') {
        const code =
          body[1] === 'x' || body[1] === 'X'
            ? parseInt(body.slice(2), 16)
            : parseInt(body.slice(1), 10);

        return Number.isFinite(code) && code > 0 && code < 0x110000
          ? String.fromCodePoint(code)
          : whole;
      }

      return ENTITIES[body.toLowerCase()] ?? whole;
    },
  );
}

function unwrap(value: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(value);

  return cdata ? cdata[1] : decodeEntities(value);
}

function field(block: string, name: string): string | null {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(
    block,
  );

  return match ? unwrap(match[1]).trim() : null;
}

function fields(block: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'g');

  for (let m = re.exec(block); m; m = re.exec(block)) {
    const value = unwrap(m[1]).trim();

    if (value) out.push(value);
  }

  return out;
}

// Until nothing changes: one pass over «<scr<script>ipt>» would leave a tag made of the pieces around the one it removed.
function stripTags(html: string): string {
  let text = html;

  for (let previous = ''; previous !== text;) {
    previous = text;
    text = text
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/(p|div|li|h\d)>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, '');
  }

  return text;
}

/** The preview as plain text: tags and the «Читать далее» link gone, entities decoded, whitespace collapsed. */
export function previewText(html: string): string {
  return decodeEntities(stripTags(html))
    .replace(/\s+/g, ' ')
    .replace(/\s*Читать далее\s*$/i, '')
    .trim();
}

// https://habr.com/ru/articles/1117958/?utm_source=… → the id, and the link without the tracking tail.
export function articleIdFromLink(link: string): number | null {
  const match = /\/(\d{4,})\/?(?:[?#]|$)/.exec(link);

  return match ? Number(match[1]) : null;
}

export function canonicalLink(id: number): string {
  return `https://habr.com/ru/articles/${id}/`;
}

export function parseHabrRss(xml: string): HabrItem[] {
  const items: HabrItem[] = [];
  const re = /<item>([\s\S]*?)<\/item>/g;

  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const block = m[1];
    const title = field(block, 'title');
    const link = field(block, 'guid') ?? field(block, 'link');
    const id = link ? articleIdFromLink(link) : null;

    if (!title || id === null) continue;

    const published = new Date(field(block, 'pubDate') ?? '');

    items.push({
      id,
      title,
      link: canonicalLink(id),
      author: field(block, 'dc:creator'),
      tags: fields(block, 'category'),
      // Only the start of the description is wanted; capping it first keeps tag stripping cheap on a huge or hostile one.
      preview: previewText(
        (field(block, 'description') ?? '').slice(0, MAX_DESCRIPTION_CHARS),
      ).slice(0, 600),
      publishedAt: Number.isNaN(published.getTime()) ? new Date() : published,
    });
  }

  return items;
}
