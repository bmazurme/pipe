import {
  englishDate,
  parseFasieProgram,
  parseNgiCalls,
  parseNlnetFeed,
  parseNlnetPropose,
  russianDeadline,
  textOf,
} from './grant-parsers';

// Small pages with the same shape as the real ones (read 2026-12-27).
const NLNET_PROPOSE = `<html><body><h1>Apply for funding</h1>
<p>Next deadline: January 3<sup>rd</sup> 2027 12:00 CET (noon)</p>
<select name="call"><option value="Restack_Fund">Restack Fund</option><option value="CodeSupply_Fund">CodeSupply Fund</option><option value="Open_Call">Other / open call</option></select>
</body></html>`;

const NLNET_FEED = `<feed><entry><title>Digital Autonomy Series</title><link href="/news/2026/x.html"/></entry>
<entry><title>Apply for funding before January 3rd 2027</title><link href="/news/2026/20261103-call.html"/></entry>
<entry><title>Apply for funding before November 3rd 2026</title><link href="/news/2026/20260903-call.html"/></entry></feed>`;

const NGI = `<div><span class="vc_tta-title-text">OIS Restack | Building a healthy Open Internet Stack</span><i></i></a></h4>
<p><strong>Opening date:<br /></strong>November 3, 2026</p><p><strong>Closing date:<br /></strong>January 3, 2027 12:00 PM (noon) CE (Brussels time).</p></div>
<div><span class="vc_tta-title-text">CodeSupply | Strengthen software supply chain security</span></a>
<p><strong>Opening date:<br /></strong>November 3, 2026.</p><p><strong>Closing date:<br /></strong>January 3, 2026 12:00 PM (noon) CET (Brussels time).</p></div>
<div><span class="vc_tta-title-text">Old call</span><p><strong>Closing date:<br /></strong>March 1, 2026</p></div>`;

const FASIE = `<h2>Конкурсы</h2><table><tr><td>Конкурс</td><td>Основные условия</td><td>Текущий статус</td></tr>
<tr><td>Старт-1</td><td>Размер гранта: до 5 млн рублей. Участники: физические лица.</td><td>Приём заявок&nbsp; завершён.</td></tr>
<tr><td>Старт-Взлёт</td><td>Размер гранта: до 3 млн рублей.</td><td>Приём заявок открыт до 30.03.2027</td></tr></table>`;

// «Развитие», «Коммерциализация»: a «Цель» column between the name and the conditions.
const FASIE_WITH_GOAL = `<table><tr><th>Конкурс</th><th>Цель</th><th>Основные условия</th><th>Текущий статус</th></tr>
<tr><td>Коммерциализация-Био</td><td>Отбор проектов.</td><td>Размер гранта: до 40 млн рублей.</td><td>Приём заявок завершён</td></tr>
<tr><td>Коммерциализация-Станкостроение</td><td>Финансирование проектов.</td><td>Размер гранта: до 50 млн рублей.</td><td>Приём заявок – до 10:00 (мск) 26 октября 2026 г.</td></tr>
<tr><td>Развитие-ИИ</td><td>ИИ.</td><td>до 30 млн.</td><td>Приём заявок – до 10:00 (мск) 2 марта 2027 г.</td></tr></table>`;

const NOW = new Date('2026-12-27T12:00:00Z');

describe('grant parsers', () => {
  it('reads dates as the sources write them', () => {
    expect(englishDate('January 3rd 2027 12:00')).toEqual(
      new Date('2027-01-03T00:00:00Z'),
    );
    expect(englishDate('November 3, 2026.')).toEqual(
      new Date('2026-11-03T00:00:00Z'),
    );
    expect(englishDate('soon')).toBeNull();
    expect(russianDeadline('Приём заявок открыт до 30.03.2027')).toEqual(
      new Date('2027-03-30T00:00:00Z'),
    );
    expect(russianDeadline('Приём заявок завершён.')).toBeNull();
    expect(
      russianDeadline('Приём заявок – до 10:00 (мск) 26 октября 2026 г.'),
    ).toEqual(new Date('2026-10-26T00:00:00Z'));
    expect(russianDeadline('до 5 мая 2027')).toEqual(
      new Date('2027-05-05T00:00:00Z'),
    );
    expect(russianDeadline('до 5 марта 2027')).toEqual(
      new Date('2027-03-05T00:00:00Z'),
    );
    expect(
      russianDeadline('Приём заявок – до 10:00 (мск) 26 октября 2026 г.'),
    ).toEqual(new Date('2026-10-26T00:00:00Z'));
    expect(russianDeadline('до 5 мая 2027')).toEqual(
      new Date('2027-05-05T00:00:00Z'),
    );
    expect(russianDeadline('до 5 марта 2027')).toEqual(
      new Date('2027-03-05T00:00:00Z'),
    );
    expect(englishDate('January 3 rd 2027')).toEqual(
      new Date('2027-01-03T00:00:00Z'),
    );
    expect(textOf('a&nbsp;b<br/>c')).toBe('a b\nc');
    // No markup survives, whatever the page throws at it.
    expect(textOf('x<script>alert(1)</script >y')).toBe('x y');
    expect(textOf('<scr<script>ipt>bad</script>ok')).not.toMatch(/[<>]/);
    expect(textOf('a &lt;b&gt; c')).not.toMatch(/[<>]/);
  });

  it('NLnet: the call of the proposal page with its funds', () => {
    expect(
      parseNlnetPropose(NLNET_PROPOSE, 'https://nlnet.nl/propose/', NOW),
    ).toEqual([
      expect.objectContaining({
        externalId: 'call:2027-01-03',
        title: 'NLnet: приём заявок до 3 января 2027 г.',
        summary: 'Фонды: Restack Fund, CodeSupply Fund. Условия — на странице.',
        isOpen: true,
        deadline: new Date('2027-01-03T00:00:00Z'),
      }),
    ]);
    expect(parseNlnetPropose('<html>no call</html>', 'u', NOW)).toEqual([]);
  });

  it('NLnet: the same call from the feed — the newest «Apply for funding», the same id', () => {
    expect(parseNlnetFeed(NLNET_FEED, NOW)).toEqual([
      expect.objectContaining({
        externalId: 'call:2027-01-03',
        url: 'https://nlnet.nl/news/2026/20261103-call.html',
        isOpen: true,
      }),
    ]);
  });

  it('NGI: every panel with its dates; a closing date before the opening is not believed; a past one is closed', () => {
    const calls = parseNgiCalls(NGI, 'https://ngi.eu/opencalls/', NOW);

    expect(calls.map((c) => [c.title, c.isOpen, c.deadline])).toEqual([
      [
        'NGI: OIS Restack | Building a healthy Open Internet Stack',
        true,
        new Date('2027-01-03T00:00:00Z'),
      ],
      [
        'NGI: CodeSupply | Strengthen software supply chain security',
        true,
        null,
      ],
      ['NGI: Old call', false, new Date('2026-03-01T00:00:00Z')],
    ]);
    expect(calls[1].summary).toContain('January 3, 2026');
  });

  it('ФАСИЕ: the table of a program, open unless it says finished, with a deadline when written', () => {
    expect(
      parseFasieProgram(
        FASIE,
        'https://fasie.ru/programs/programma-start/',
        'programma-start',
        NOW,
      ),
    ).toEqual([
      expect.objectContaining({
        externalId: 'programma-start:старт-1',
        title: 'ФАСИЕ — Старт-1',
        isOpen: false,
        deadline: null,
        status: 'Приём заявок завершён.',
      }),
      expect.objectContaining({
        title: 'ФАСИЕ — Старт-Взлёт',
        isOpen: true,
        deadline: new Date('2027-03-30T00:00:00Z'),
      }),
    ]);
    expect(
      parseFasieProgram('<html>other layout</html>', 'u', 'p', NOW),
    ).toEqual([]);
  });

  it('ФАСИЕ: finds the columns by the header — the status is not taken from the conditions; a passed deadline is closed', () => {
    expect(
      parseFasieProgram(
        FASIE_WITH_GOAL,
        'u',
        'programma-kommertsializatsiya',
        NOW,
      ).map((c) => [c.title, c.isOpen, c.deadline, c.summary]),
    ).toEqual([
      [
        'ФАСИЕ — Коммерциализация-Био',
        false,
        null,
        'Отбор проектов. Размер гранта: до 40 млн рублей.',
      ],
      [
        'ФАСИЕ — Коммерциализация-Станкостроение',
        false,
        new Date('2026-10-26T00:00:00Z'),
        'Финансирование проектов. Размер гранта: до 50 млн рублей.',
      ],
      [
        'ФАСИЕ — Развитие-ИИ',
        true,
        new Date('2027-03-02T00:00:00Z'),
        'ИИ. до 30 млн.',
      ],
    ]);
  });
});
