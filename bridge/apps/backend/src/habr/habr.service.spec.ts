import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
} from '../loop/telegram-callbacks';
import { HabrService } from './habr.service';
import { DEFAULT_STOP_WORDS, DEFAULT_TOPICS } from './habr-defaults';

type Row = Record<string, any>;

// Just enough of a TypeORM repository: an in-memory list keyed by `id`.
function repo(initial: Row[] = []) {
  const rows = new Map<number, Row>(initial.map((row) => [row.id, { ...row }]));

  return {
    rows,
    create: (value: Row) => ({ ...value }),
    findOne: jest.fn(
      async ({ where }: { where: Row }) => rows.get(where.id) ?? null,
    ),
    find: jest.fn(async (options?: { where?: Row }) => {
      const where = options?.where ?? {};
      const all = [...rows.values()].map((row) => ({ ...row }));

      if (where.feedback)
        return all
          .filter((row) => row.feedback !== null && row.feedback !== undefined)
          .sort(
            (a, b) =>
              (b.feedbackAt?.getTime() ?? 0) - (a.feedbackAt?.getTime() ?? 0),
          );
      if (where.status)
        return all.filter(
          (row) =>
            row.status === where.status &&
            (!where.publishedAt || row.publishedAt >= where.publishedAt._value),
        );
      if (where.id?._value)
        return all.filter((row) => where.id._value.includes(row.id));

      return all;
    }),
    save: jest.fn(async (value: Row | Row[]) => {
      for (const row of Array.isArray(value) ? value : [value])
        rows.set(row.id, { ...rows.get(row.id), ...row });

      return value;
    }),
    update: jest.fn(async (where: Row, patch: Row) => {
      if (where.feedback) {
        for (const row of rows.values())
          if (row.feedback !== null && row.feedback !== undefined)
            Object.assign(row, patch);

        return;
      }

      Object.assign(rows.get(where.id) ?? {}, patch);
    }),
    count: jest.fn(
      async ({ where }: { where: Row }) =>
        [...rows.values()].filter((row) =>
          where.feedback !== undefined
            ? row.feedback === where.feedback
            : row.status === where.status,
        ).length,
    ),
    delete: jest.fn(async () => undefined),
  };
}

const MSK_MORNING = new Date('2026-12-09T06:30:00Z'); // 09:30 in Moscow
const MSK_EARLY = new Date('2026-12-09T03:00:00Z'); // 06:00
const MSK_NIGHT = new Date('2026-12-09T20:30:00Z'); // 23:30

function article(id: number, over: Row = {}): Row {
  return {
    id,
    title: `DevOps статья ${id}`,
    link: `https://habr.com/ru/articles/${id}/`,
    author: 'a',
    tags: [],
    preview: 'о Docker',
    publishedAt: new Date(MSK_MORNING.getTime() - 3_600_000),
    sources: ['hub:devops'],
    status: 'new',
    firstSeenAt: MSK_MORNING,
    sentAt: null,
    score: null,
    ...over,
  };
}

function make(
  options: {
    settings?: Row;
    articles?: Row[];
    send?: (body: any) => any;
    llm?: { rate: jest.Mock };
    callbacks?: TelegramCallbackRegistry;
  } = {},
) {
  const settingsRepo = repo(
    options.settings ? [{ id: 1, ...options.settings }] : [],
  );
  const articles = repo(options.articles ?? []);
  const sent: any[] = [];
  const telegram = {
    chatId: () => '111',
    request: jest.fn(async (_method: string, body: any) => {
      sent.push(body);

      return options.send ? options.send(body) : { ok: true, result: true };
    }),
  };
  const notifier = { send: jest.fn(async () => true) };
  const chats = {
    list: jest.fn(async () => [
      {
        chatId: '-100500',
        title: 'Хабр для меня',
        type: 'supergroup',
        botStatus: 'member',
      },
    ]),
  };
  const commands = new TelegramCommandRegistry();
  const service = new HabrService(
    settingsRepo as any,
    articles as any,
    telegram as any,
    notifier as any,
    chats as any,
    commands,
    options.llm as any,
    options.callbacks,
  );

  service.onModuleInit();

  return {
    service,
    settingsRepo,
    articles,
    telegram,
    notifier,
    commands,
    sent,
  };
}

const base = {
  enabled: true,
  chatId: null,
  chatTitle: null,
  digestHour: 9,
  timezone: 'Europe/Moscow',
  digestSize: 5,
  topics: DEFAULT_TOPICS,
  stopWords: DEFAULT_STOP_WORDS,
  lastDigestDate: null,
  lastDigestAt: null,
  lastFetchAt: null,
  lastError: null,
};

describe('HabrService', () => {
  afterEach(() => jest.restoreAllMocks());

  it("creates its settings with the owner's topics and stop words on first use", async () => {
    const { service, settingsRepo } = make();
    const settings = await service.settings();

    expect(settings.topics.map((t) => t.key)).toEqual([
      'js',
      'ml',
      'ai',
      'devops',
      'algo',
      'diy',
    ]);
    expect(settings.stopWords).toEqual(
      expect.arrayContaining(['wordpress', 'госзакупк*']),
    );
    expect(settings.digestSize).toBe(5);
    expect(settingsRepo.rows.size).toBe(1);
  });

  it('reads every hub of every topic once, plus the daily top', async () => {
    const { service } = make();
    const feeds = service.feeds(await service.settings());

    expect(feeds.map((feed) => feed.source)).toEqual([
      'hub:javascript',
      'hub:typescript',
      'hub:machine_learning',
      'hub:artificial_intelligence',
      'hub:devops',
      'hub:algorithms',
      'hub:diy',
      'top',
    ]);
    expect(feeds[0].url).toBe(
      'https://habr.com/ru/rss/hubs/javascript/articles/?fl=ru',
    );
  });

  describe('digestDue', () => {
    const { service } = make();

    it('is due from the digest hour until the evening, once a local day', () => {
      expect(service.digestDue({ ...base } as any, MSK_MORNING)).toBe(true);
      expect(service.digestDue({ ...base } as any, MSK_EARLY)).toBe(false);
      expect(service.digestDue({ ...base } as any, MSK_NIGHT)).toBe(false);
      expect(
        service.digestDue(
          { ...base, lastDigestDate: '2026-12-09' } as any,
          MSK_MORNING,
        ),
      ).toBe(false);
      expect(
        service.digestDue(
          { ...base, lastDigestDate: '2026-12-08' } as any,
          MSK_MORNING,
        ),
      ).toBe(true);
    });

    it('is never due while it is off', () => {
      expect(
        service.digestDue({ ...base, enabled: false } as any, MSK_MORNING),
      ).toBe(false);
    });

    it("counts the day in the owner's time zone, not UTC", () => {
      // 21:30 UTC on the 8th is already 00:30 on the 9th in Moscow
      expect(
        service.digestDue(
          { ...base, digestHour: 0, lastDigestDate: '2026-12-08' } as any,
          new Date('2026-12-08T21:30:00Z'),
        ),
      ).toBe(true);
    });
  });

  describe('fetchAll', () => {
    const feedXml = (id: number, title: string) =>
      `<rss><channel><item><title>${title}</title><guid>https://habr.com/ru/articles/${id}/</guid><description>превью</description><pubDate>Wed, 09 Dec 2026 05:00:00 GMT</pubDate><category>docker</category></item></channel></rss>`;

    it('keeps going when some feeds fail: the others are stored, the failures named', async () => {
      const { service, articles } = make({ settings: base });

      jest.spyOn(global, 'fetch').mockImplementation((async (input: URL) => {
        const url = String(input);

        if (url.includes('/devops/')) return new Response('', { status: 503 });
        if (url.includes('/diy/')) throw new Error('timeout');

        return new Response(
          feedXml(url.includes('top') ? 200002 : 100001, 'DevOps'),
        );
      }) as any);

      const result = await service.fetchAll(MSK_MORNING, 0);

      expect(result.failed).toEqual(['hub:devops', 'hub:diy']);
      expect(result.feeds).toBe(8);
      expect([...articles.rows.keys()].sort()).toEqual([100001, 200002]);
      expect(articles.rows.get(100001)!.sources).toEqual(
        expect.arrayContaining(['hub:javascript', 'hub:typescript']),
      );
      expect(articles.rows.get(200002)!.sources).toEqual(['top']);
      expect((await service.settings()).lastFetchAt).toEqual(MSK_MORNING);
    });

    it('does not mark the read as done when every feed failed', async () => {
      const { service } = make({ settings: base });

      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('network down'));

      const result = await service.fetchAll(MSK_MORNING, 0);

      expect(result.failed).toHaveLength(8);
      expect((await service.settings()).lastFetchAt).toBeNull();
    });

    it('asks Habr politely: a user agent of its own, a timeout, no body kept for a refusal', async () => {
      const { service } = make({ settings: base });
      const spy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(new Response('<rss/>'));

      await service.fetchAll(MSK_MORNING, 0);

      const init = spy.mock.calls[0][1] as RequestInit;

      expect((init.headers as Record<string, string>)['User-Agent']).toContain(
        'ntlstl-bridge',
      );
      expect(init.signal).toBeDefined();
    });

    it('follows a redirect only within Habr, and never to another host', async () => {
      const { service, articles } = make({ settings: base });
      const spy = jest.spyOn(global, 'fetch').mockImplementation((async (
        input: URL,
      ) => {
        const url = String(input);

        if (url.includes('/javascript/'))
          return new Response(null, {
            status: 301,
            headers: { location: '/ru/rss/moved/' },
          });
        if (url.includes('/moved/')) return new Response(feedXml(100001, 'JS'));
        if (url.includes('/typescript/'))
          return new Response(null, {
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          });

        return new Response('<rss/>');
      }) as any);

      const result = await service.fetchAll(MSK_MORNING, 0);

      expect(articles.rows.has(100001)).toBe(true);
      expect(result.failed).toEqual(['hub:typescript']);
      expect(spy.mock.calls.map(([url]) => String(url))).not.toContain(
        'http://169.254.169.254/latest/meta-data/',
      );
      expect((spy.mock.calls[0][1] as RequestInit).redirect).toBe('manual');
    });

    it('gives up on a redirect loop', async () => {
      const { service } = make({ settings: base });

      jest.spyOn(global, 'fetch').mockImplementation(
        (async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://habr.com/ru/rss/loop/' },
          })) as any,
      );

      const result = await service.fetchAll(MSK_MORNING, 0);

      expect(result.failed).toHaveLength(8);
    });

    it('refuses a feed that is far too big, by its header or by what arrives', async () => {
      const { service } = make({ settings: base });
      const huge = 'x'.repeat(4 * 1024 * 1024 + 1);

      jest.spyOn(global, 'fetch').mockImplementation((async (input: URL) =>
        String(input).includes('/javascript/')
          ? new Response('<rss/>', {
              headers: { 'content-length': String(10 * 1024 * 1024) },
            })
          : new Response(huge)) as any);

      const result = await service.fetchAll(MSK_MORNING, 0);

      expect(result.failed).toHaveLength(8);
    });

    it('does nothing while it is switched off', async () => {
      const { service } = make({ settings: { ...base, enabled: false } });
      const spy = jest.spyOn(global, 'fetch');

      await service.fetchAll(MSK_MORNING, 0);

      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('sendDigest', () => {
    it('sends the best five to the bound chat, marks them sent and the day done', async () => {
      const rows = [1, 2, 3, 4, 5, 6, 7].map((id) =>
        article(id, { sources: ['hub:devops', 'top'] }),
      );
      const { service, sent, articles, settingsRepo } = make({
        settings: { ...base, chatId: '-100500', chatTitle: 'Хабр для меня' },
        articles: rows,
      });

      expect(await service.sendDigest(MSK_MORNING)).toBe('sent');
      expect(sent).toHaveLength(1);
      expect(sent[0].chat_id).toBe('-100500');
      expect(sent[0].text).toContain('📰 Хабр — подборка на 9 декабря');
      expect(sent[0].text.match(/^\d\. /gm) ?? []).toHaveLength(5);
      expect(sent[0].text).not.toContain('Отдельный чат не привязан');
      expect(
        [...articles.rows.values()].filter((row) => row.status === 'sent'),
      ).toHaveLength(5);
      expect(settingsRepo.rows.get(1)!.lastDigestDate).toBe('2026-12-09');
    });

    it("goes to the owner's chat with a hint while no separate chat is bound", async () => {
      const { service, sent } = make({
        settings: base,
        articles: [article(1)],
      });

      await service.sendDigest(MSK_MORNING);

      expect(sent[0].chat_id).toBe('111');
      expect(sent[0].text).toContain('/habr_chat');
    });

    it('never sends an article twice, an old one, or one with a stop word', async () => {
      const { service, sent } = make({
        settings: base,
        articles: [
          article(1, { status: 'sent' }),
          article(2, {
            publishedAt: new Date(MSK_MORNING.getTime() - 48 * 3_600_000),
          }),
          article(3, { title: 'DevOps для WordPress' }),
          article(4, { title: 'Госзакупки и DevOps' }),
          article(5),
        ],
      });

      expect(await service.sendDigest(MSK_MORNING)).toBe('sent');
      expect(sent[0].text).toContain('/articles/5/');
      for (const id of [1, 2, 3, 4])
        expect(sent[0].text).not.toContain(`/articles/${id}/`);
    });

    it('says «empty» and still counts the day when nothing fits, without sending anything', async () => {
      const { service, sent, settingsRepo } = make({
        settings: base,
        articles: [article(1, { status: 'sent' })],
      });

      expect(await service.sendDigest(MSK_MORNING)).toBe('empty');
      expect(sent).toHaveLength(0);
      expect(settingsRepo.rows.get(1)!.lastDigestDate).toBe('2026-12-09');
    });

    it('keeps the day open when it is empty because Habr cannot be read, and closes it once the feeds answer', async () => {
      const { service, settingsRepo } = make({ settings: base });

      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('network down'));
      await service.fetchAll(MSK_MORNING, 0);

      expect(await service.sendDigest(MSK_MORNING)).toBe('empty');
      expect(settingsRepo.rows.get(1)!.lastDigestDate).toBeNull();

      jest
        .spyOn(global, 'fetch')
        .mockImplementation((async () => new Response('<rss/>')) as any);
      await service.fetchAll(MSK_MORNING, 0);

      expect(await service.sendDigest(MSK_MORNING)).toBe('empty');
      expect(settingsRepo.rows.get(1)!.lastDigestDate).toBe('2026-12-09');
    });

    it('keeps everything as it was when Telegram refuses, remembers why, and the next try sends', async () => {
      let fail = true;
      const { service, articles, settingsRepo } = make({
        settings: { ...base, chatId: '-100500' },
        articles: [article(1)],
        send: () =>
          fail
            ? { ok: false, reason: 'Bad Request: chat not found' }
            : { ok: true, result: true },
      });

      expect(await service.sendDigest(MSK_MORNING)).toBe('failed');
      expect(articles.rows.get(1)!.status).toBe('new');
      expect(settingsRepo.rows.get(1)!.lastDigestDate).toBeNull();
      expect(settingsRepo.rows.get(1)!.lastError).toBe(
        'Bad Request: chat not found',
      );

      fail = false;
      expect(await service.sendDigest(MSK_MORNING)).toBe('sent');
      expect(settingsRepo.rows.get(1)!.lastError).toBeNull();
    });

    it('/habr_now style (force) sends outside the hour and does not use up the morning', async () => {
      const { service, settingsRepo } = make({
        settings: { ...base, lastDigestDate: '2026-12-09' },
        articles: [article(1)],
      });

      expect(await service.sendDigest(MSK_NIGHT, true)).toBe('sent');
      expect(settingsRepo.rows.get(1)!.lastDigestDate).toBe('2026-12-09');
      expect(settingsRepo.rows.get(1)!.lastDigestAt).toEqual(MSK_NIGHT);
    });

    it('is off while disabled, unless forced', async () => {
      const { service } = make({
        settings: { ...base, enabled: false },
        articles: [article(1)],
      });

      expect(await service.sendDigest(MSK_MORNING)).toBe('off');
      expect(await service.sendDigest(MSK_MORNING, true)).toBe('sent');
    });
  });

  describe('digestTick', () => {
    it('reads the feeds first when they have not been read lately, then sends once', async () => {
      const { service, sent } = make({
        settings: { ...base, lastFetchAt: null },
        articles: [article(1)],
      });
      const fetchAll = jest
        .spyOn(service, 'fetchAll')
        .mockResolvedValue({ feeds: 8, failed: [], added: 0 });

      jest.useFakeTimers().setSystemTime(MSK_MORNING);
      try {
        await service.digestTick();
        await service.digestTick();
      } finally {
        jest.useRealTimers();
      }

      expect(fetchAll).toHaveBeenCalledTimes(1);
      expect(sent).toHaveLength(1);
    });

    it('tells the owner once a day when the digest cannot be sent', async () => {
      const { service, notifier } = make({
        settings: { ...base, lastFetchAt: MSK_MORNING },
        articles: [article(1)],
        send: () => ({ ok: false, reason: 'Forbidden: bot was kicked' }),
      });

      jest.useFakeTimers().setSystemTime(MSK_MORNING);
      try {
        await service.digestTick();
        await service.digestTick();
      } finally {
        jest.useRealTimers();
      }

      expect(notifier.send).toHaveBeenCalledTimes(1);
      expect((notifier.send.mock.calls[0] as unknown[])[0]).toContain(
        'Forbidden: bot was kicked',
      );
    });

    it('does nothing outside the digest window', async () => {
      const { service, sent } = make({
        settings: base,
        articles: [article(1)],
      });

      jest.useFakeTimers().setSystemTime(MSK_EARLY);
      try {
        await service.digestTick();
      } finally {
        jest.useRealTimers();
      }

      expect(sent).toHaveLength(0);
    });
  });

  describe('commands', () => {
    it('registers the /habr family', () => {
      const { commands } = make();

      expect(commands.list()).toEqual([
        '/habr',
        '/habr_chat',
        '/habr_llm',
        '/habr_now',
        '/habr_off',
        '/habr_on',
        '/habr_stop',
        '/habr_taste',
        '/habr_unstop',
      ]);
    });

    it('/habr shows the state: chat, topics, exclusions, and what is not readable', async () => {
      const { commands } = make({ settings: base, articles: [article(1)] });
      const text = await commands.dispatch('/habr', '');

      expect(text).toContain('📰 Хабр: включён');
      expect(text).toContain('не привязан');
      expect(text).toContain(
        'JS/TS, Машинное обучение, ИИ, DevOps, Алгоритмы, DIY',
      );
      expect(text).toContain('wordpress');
      expect(text).toContain('ждут отбора: 1');
    });

    it('/habr_chat lists where the bot is, binds a chat after a test message, and unbinds', async () => {
      const { commands, sent, settingsRepo } = make({ settings: base });

      expect(await commands.dispatch('/habr_chat', '')).toContain(
        '/habr_chat -100500',
      );
      expect(await commands.dispatch('/habr_chat', '-100500')).toContain(
        '«Хабр для меня»',
      );
      expect(sent[0].chat_id).toBe('-100500');
      expect(settingsRepo.rows.get(1)).toMatchObject({
        chatId: '-100500',
        chatTitle: 'Хабр для меня',
      });
      expect(await commands.dispatch('/habr_chat', 'off')).toContain('отвязан');
      expect(settingsRepo.rows.get(1)!.chatId).toBeNull();
    });

    it('/habr_chat does not bind a chat the bot cannot write to, and says why', async () => {
      const { commands, settingsRepo } = make({
        settings: base,
        send: () => ({ ok: false, reason: 'Bad Request: chat not found' }),
      });

      expect(await commands.dispatch('/habr_chat', '-100999')).toContain(
        'chat not found',
      );
      expect(settingsRepo.rows.get(1)!.chatId).toBeNull();
    });

    it('/habr_chat refuses what is not a chat id before asking Telegram', async () => {
      const { commands, telegram, settingsRepo } = make({ settings: base });

      for (const junk of ['привет', '-100 500', '@ab', 'https://t.me/x']) {
        expect(await commands.dispatch('/habr_chat', junk)).toContain(
          'не похоже на id чата',
        );
      }
      expect(telegram.request).not.toHaveBeenCalled();
      expect(settingsRepo.rows.get(1)!.chatId).toBeNull();
    });

    it('/habr_stop and /habr_unstop edit the exclusions once each', async () => {
      const { commands, settingsRepo } = make({ settings: base });

      expect(await commands.dispatch('/habr_stop', 'Криптовалют*')).toContain(
        'криптовалют*',
      );
      expect(await commands.dispatch('/habr_stop', 'криптовалют*')).toContain(
        'уже в исключениях',
      );
      expect(settingsRepo.rows.get(1)!.stopWords).toContain('криптовалют*');
      expect(await commands.dispatch('/habr_unstop', 'криптовалют*')).toContain(
        'Снова',
      );
      expect(await commands.dispatch('/habr_unstop', 'криптовалют*')).toContain(
        'не было',
      );
      expect(await commands.dispatch('/habr_stop', '')).toContain(
        'Пришлите слово',
      );
    });

    it('/habr_off and /habr_on switch it, /habr_now sends at once', async () => {
      const { commands, settingsRepo, sent } = make({
        settings: base,
        // /habr_now reads the real clock: the article must be young by it, not by the fixed test morning.
        articles: [
          article(1, { publishedAt: new Date(Date.now() - 3_600_000) }),
        ],
      });

      jest.spyOn(global, 'fetch').mockResolvedValue(new Response('<rss/>'));

      expect(await commands.dispatch('/habr_off', '')).toContain('выключена');
      expect(settingsRepo.rows.get(1)!.enabled).toBe(false);
      expect(await commands.dispatch('/habr_on', '')).toContain('включена');
      expect(await commands.dispatch('/habr_now', '')).toContain(
        'Отправил подборку',
      );
      expect(sent).toHaveLength(1);
    });
  });
  describe('rating by a model', () => {
    const llmSettings = {
      ...base,
      llmEnabled: true,
      llmModels: ['haiku', 'deepseek'],
      llmStatus: null,
    };
    const rows = () => [
      article(101, { title: 'Docker: обычный разбор' }),
      article(102, { title: 'Docker: разбор с цифрами' }),
    ];
    const rating = (id: number, score: number, why = 'полезно') =>
      [id, { score, why }] as const;

    it('puts the unrated best to the model once, blends its rating in, keeps it on the article and shows the reason', async () => {
      const llm = {
        rate: jest.fn<Promise<any>, any[]>(async () => ({
          ratings: new Map([
            rating(101, 1, 'реклама'),
            rating(102, 10, 'с цифрами'),
          ]),
          model: 'haiku',
          status: 'оценила haiku: 2 из 2',
        })),
      };
      const { service, sent, articles, settingsRepo } = make({
        settings: llmSettings,
        articles: rows(),
        llm,
      });

      expect(await service.sendDigest(MSK_MORNING)).toBe('sent');
      expect(llm.rate).toHaveBeenCalledTimes(1);
      expect(llm.rate.mock.calls[0][0]).toEqual(['haiku', 'deepseek']);
      expect(sent[0].text.indexOf('с цифрами')).toBeLessThan(
        sent[0].text.indexOf('обычный разбор'),
      );
      expect(sent[0].text).toContain('💡 с цифрами');
      expect(articles.rows.get(102)).toMatchObject({
        llmScore: 10,
        llmModel: 'haiku',
        status: 'sent',
      });
      expect(settingsRepo.rows.get(1)!.llmStatus).toBe('оценила haiku: 2 из 2');
    });

    it('does not ask again for what is already rated (a digest sent again)', async () => {
      const llm = { rate: jest.fn() };
      const { service } = make({
        settings: llmSettings,
        articles: [
          article(101, { llmScore: 8, llmReason: 'ок', llmModel: 'haiku' }),
        ],
        llm,
      });

      expect(await service.sendDigest(MSK_MORNING)).toBe('sent');
      expect(llm.rate).not.toHaveBeenCalled();
    });

    it('goes by topics alone, and says so, when no model answers', async () => {
      const llm = {
        rate: jest.fn<Promise<any>, any[]>(async () => ({
          ratings: new Map(),
          model: null,
          status: 'модели не справились (haiku — не ответила) — по темам',
        })),
      };
      const { service, sent, settingsRepo } = make({
        settings: llmSettings,
        articles: rows(),
        llm,
      });

      expect(await service.sendDigest(MSK_MORNING)).toBe('sent');
      expect(sent[0].text).not.toContain('💡');
      expect(settingsRepo.rows.get(1)!.llmStatus).toContain('по темам');
    });

    it('asks nobody when the rating is off', async () => {
      const llm = { rate: jest.fn() };
      const { service } = make({
        settings: { ...llmSettings, llmEnabled: false },
        articles: rows(),
        llm,
      });

      expect(await service.sendDigest(MSK_MORNING)).toBe('sent');
      expect(llm.rate).not.toHaveBeenCalled();
    });

    it('says «busy» to a second send while one is waiting for the model', async () => {
      let release: (value: any) => void = () => undefined;
      const llm = {
        rate: jest.fn(
          () =>
            new Promise((resolve) => {
              release = resolve;
            }),
        ),
      };
      const { service, commands } = make({
        settings: llmSettings,
        articles: rows(),
        llm,
      });
      const first = service.sendDigest(MSK_MORNING);

      await new Promise((resolve) => setImmediate(resolve));
      expect(await service.sendDigest(MSK_MORNING)).toBe('busy');
      jest.spyOn(global, 'fetch').mockResolvedValue(new Response('<rss/>'));
      expect(await commands.dispatch('/habr_now', '')).toContain(
        'уже собирается',
      );
      release({ ratings: new Map(), model: null, status: 'x' });
      expect(await first).toBe('sent');
    });

    it('/habr_llm shows, switches and sets the models, refusing unknown ones; /habr shows the last status', async () => {
      const { commands, settingsRepo } = make({
        settings: { ...llmSettings, llmStatus: 'оценила haiku: 5 из 5' },
      });

      expect(await commands.dispatch('/habr_llm', '')).toContain(
        'haiku → deepseek',
      );
      expect(await commands.dispatch('/habr_llm', 'gpt qwen')).toContain(
        'gpt → qwen',
      );
      expect(settingsRepo.rows.get(1)!.llmModels).toEqual(['gpt', 'qwen']);
      expect(await commands.dispatch('/habr_llm', 'llama')).toContain(
        'Не знаю модель: llama',
      );
      expect(settingsRepo.rows.get(1)!.llmModels).toEqual(['gpt', 'qwen']);
      expect(await commands.dispatch('/habr_llm', 'off')).toContain('по темам');
      expect(settingsRepo.rows.get(1)!.llmEnabled).toBe(false);
      expect(await commands.dispatch('/habr_llm', 'on')).toContain('включена');
      expect(await commands.dispatch('/habr', '')).toContain(
        'Последняя оценка: оценила haiku',
      );
    });
  });
  describe('votes under the digest', () => {
    const voted = (id: number, feedback: number, over: Row = {}) =>
      article(id, {
        status: 'sent',
        feedback,
        feedbackAt: new Date(MSK_MORNING.getTime() - id * 1000),
        ...over,
      });

    it('puts 👍/👎 buttons, one row per article, under the digest', async () => {
      const { service, sent } = make({
        settings: base,
        articles: [article(101), article(102)],
      });

      await service.sendDigest(MSK_MORNING);

      expect(sent[0].reply_markup.inline_keyboard).toEqual([
        [
          {
            text: '👍 1',
            callback_data: expect.stringMatching(/^habr:up:10[12]$/),
          },
          {
            text: '👎 1',
            callback_data: expect.stringMatching(/^habr:down:10[12]$/),
          },
        ],
        [
          {
            text: '👍 2',
            callback_data: expect.stringMatching(/^habr:up:10[12]$/),
          },
          {
            text: '👎 2',
            callback_data: expect.stringMatching(/^habr:down:10[12]$/),
          },
        ],
      ]);
    });

    it('records a vote from the button, takes it back on the same button, and lets the last press win', async () => {
      const callbacks = new TelegramCallbackRegistry();
      const { articles } = make({
        settings: base,
        articles: [article(101, { status: 'sent' })],
        callbacks,
      });

      expect(await callbacks.dispatch('habr:up:101')).toContain('👍 Учту');
      expect(articles.rows.get(101)).toMatchObject({ feedback: 1 });
      expect(articles.rows.get(101)!.feedbackAt).toBeInstanceOf(Date);
      expect(await callbacks.dispatch('habr:down:101')).toContain('👎 Учту');
      expect(articles.rows.get(101)).toMatchObject({ feedback: -1 });
      expect(await callbacks.dispatch('habr:down:101')).toContain(
        'Отметка снята',
      );
      expect(articles.rows.get(101)).toMatchObject({
        feedback: null,
        feedbackAt: null,
      });
    });

    it('answers kindly to a button of an article that is gone and to nonsense', async () => {
      const callbacks = new TelegramCallbackRegistry();

      make({ settings: base, callbacks });

      expect(await callbacks.dispatch('habr:up:999999')).toContain(
        'уже удалена',
      );
      expect(await callbacks.dispatch('habr:sideways:1')).toBe(
        'Не понял кнопку',
      );
      expect(await callbacks.dispatch('habr:up:abc')).toBe('Не понял кнопку');
    });

    it('lifts what the owner liked and sinks what they did not, even with no model', async () => {
      const { service, sent } = make({
        settings: { ...base, digestSize: 1 },
        articles: [
          voted(1, 1, { tags: ['k8s'], author: 'good' }),
          voted(2, -1, { tags: ['php'], author: 'bad' }),
          article(101, { tags: ['php'], author: 'bad' }),
          article(102, { tags: ['k8s'], author: 'good' }),
        ],
      });

      await service.sendDigest(MSK_MORNING);

      expect(sent[0].text).toContain('/102/');
      expect(sent[0].text).not.toContain('/101/');
    });

    it('shows the model the titles it liked and disliked', async () => {
      const llm = {
        rate: jest.fn<Promise<any>, any[]>(async () => ({
          ratings: new Map(),
          model: null,
          status: 'x',
        })),
      };
      const { service } = make({
        settings: {
          ...base,
          llmEnabled: true,
          llmModels: ['haiku'],
          llmStatus: null,
        },
        articles: [
          voted(1, 1, { title: 'Понравилась' }),
          voted(2, -1, { title: 'Не понравилась' }),
          article(101),
        ],
        llm,
      });

      await service.sendDigest(MSK_MORNING);

      expect(llm.rate.mock.calls[0][5]).toEqual({
        liked: ['Понравилась'],
        disliked: ['Не понравилась'],
      });
    });

    it('keeps a voted article past 30 days: only the unvoted are deleted at that age', async () => {
      const { service, articles } = make({ settings: base });

      jest.spyOn(global, 'fetch').mockResolvedValue(new Response('<rss/>'));
      await service.fetchAll(MSK_MORNING, 0);

      const [young, old] = articles.delete.mock.calls as any[][];

      expect(young[0].feedback).toBeDefined();
      expect(old[0].feedback).toBeUndefined();
      expect(MSK_MORNING.getTime() - old[0].firstSeenAt._value.getTime()).toBe(
        180 * 86_400_000,
      );
    });

    it('/habr_taste says what it has learned, and /habr_taste reset forgets it', async () => {
      const { commands, articles } = make({
        settings: base,
        articles: [
          voted(1, 1, { tags: ['k8s'], author: 'good' }),
          voted(2, -1, { tags: ['php'], author: null }),
        ],
      });

      expect(await commands.dispatch('/habr', '')).toContain('👍 1 · 👎 1');

      const text = await commands.dispatch('/habr_taste', '');

      expect(text).toContain('Больше: @good (+1), #k8s (+1)');
      expect(text).toContain('Меньше: #php (-1)');
      expect(await commands.dispatch('/habr_taste', 'reset')).toContain(
        'сброшены',
      );
      expect(articles.rows.get(1)!.feedback).toBeNull();
      expect(await commands.dispatch('/habr_taste', '')).toContain(
        'Отметок пока нет',
      );
    });
  });
});
