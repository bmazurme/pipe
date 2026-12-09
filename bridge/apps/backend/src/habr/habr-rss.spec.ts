import {
  articleIdFromLink,
  decodeEntities,
  parseHabrRss,
  previewText,
} from './habr-rss';

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Хабр</title>
<item>
  <title><![CDATA[Как мы ускорили CI в 3 раза: Docker &amp; кэш]]></title>
  <guid isPermaLink="true">https://habr.com/ru/articles/1117958/</guid>
  <link>https://habr.com/ru/articles/1117958/?utm_source=habrahabr&amp;utm_medium=rss&amp;utm_campaign=1117958</link>
  <description><![CDATA[<img src="https://habrastorage.org/x.png" /><p>Пока одни тратят&nbsp;деньги, другие &laquo;кэшируют&raquo;.</p><a href="https://habr.com/ru/articles/1117958/">Читать далее</a>]]></description>
  <pubDate>Wed, 09 Dec 2026 11:43:42 GMT</pubDate>
  <dc:creator>aleksandr</dc:creator>
  <category>docker</category><category><![CDATA[CI/CD]]></category>
</item>
<item><title>Без ссылки</title></item>
<item>
  <title>Статья без даты</title>
  <link>https://habr.com/ru/articles/42424/</link>
</item>
</channel></rss>`;

describe('habr-rss', () => {
  it('reads title, id, canonical link, author, tags, preview and date', () => {
    const [first] = parseHabrRss(FEED);

    expect(first.id).toBe(1117958);
    expect(first.title).toBe('Как мы ускорили CI в 3 раза: Docker &amp; кэш');
    expect(first.link).toBe('https://habr.com/ru/articles/1117958/');
    expect(first.author).toBe('aleksandr');
    expect(first.tags).toEqual(['docker', 'CI/CD']);
    expect(first.preview).toBe('Пока одни тратят деньги, другие «кэшируют».');
    expect(first.publishedAt.toISOString()).toBe('2026-12-09T11:43:42.000Z');
  });

  it('skips an item without an article id, and keeps one without a date (dated now)', () => {
    const items = parseHabrRss(FEED);

    expect(items.map((item) => item.id)).toEqual([1117958, 42424]);
    expect(Number.isNaN(items[1].publishedAt.getTime())).toBe(false);
  });

  it('returns nothing for a body that is not a feed', () => {
    expect(parseHabrRss('<html>captcha</html>')).toEqual([]);
    expect(parseHabrRss('')).toEqual([]);
  });

  it('decodes named, decimal and hex entities and leaves an unknown one alone', () => {
    expect(
      decodeEntities('a&nbsp;b &#8212; c &#x41; &unknown; &#999999999;'),
    ).toBe('a b — c A &unknown; &#999999999;');
  });

  it('turns preview HTML into text without the «read more» tail', () => {
    expect(
      previewText('<p>Один</p><p>Два<br/>три</p><a>Читать далее</a>'),
    ).toBe('Один Два три');
  });

  it('leaves no tag behind when tags are nested in each other', () => {
    expect(
      previewText('Текст <scr<script>ipt>alert(1)</scr</script>ipt> дальше'),
    ).not.toMatch(/<\/?script/i);
    expect(previewText('a <<b>b> c')).not.toContain('<');
  });

  it('takes the id from a link with a tracking tail, a company blog path or none', () => {
    expect(
      articleIdFromLink('https://habr.com/ru/articles/123456/?utm_source=x'),
    ).toBe(123456);
    expect(
      articleIdFromLink('https://habr.com/ru/companies/acme/articles/987654/'),
    ).toBe(987654);
    expect(articleIdFromLink('https://habr.com/ru/articles/')).toBeNull();
  });
});
