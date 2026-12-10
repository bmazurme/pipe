import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import {
  In,
  IsNull,
  LessThan,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
} from '../loop/telegram-callbacks';
import { NotifyService } from '../telegram/notify.service';
import { TelegramChatsService } from '../telegram/telegram-chats.service';
import { TelegramService } from '../telegram/telegram.service';
import { HabrArticle } from './entities/habr-article.entity';
import { HabrSettings } from './entities/habr-settings.entity';
import { digestKeyboard, formatDigest } from './habr-digest';
import { type Taste, affinity, learnTaste, strongest } from './habr-learn';
import { HabrLlmService } from './habr-llm.service';
import { blendScore, type LlmItem } from './habr-llm';
import {
  DEFAULT_DIGEST_HOUR,
  DEFAULT_DIGEST_SIZE,
  DEFAULT_LLM_MODELS,
  LLM_BATCH,
  LLM_MODEL_CHOICES,
  DEFAULT_STOP_WORDS,
  DEFAULT_TIMEZONE,
  DEFAULT_TOPICS,
  MAX_AGE_HOURS,
} from './habr-defaults';
import { type HabrItem, parseHabrRss } from './habr-rss';
import { type Scored, pickDigest, scoreCandidate } from './habr-score';

const FETCH_EVERY_MS = 30 * 60_000;
const DIGEST_CHECK_EVERY_MS = 5 * 60_000;
const FEED_TIMEOUT_MS = 15_000;
// A pause between two feeds: seven hubs and the top are eight requests, and Habr is not in a hurry to be asked eight times a second.
const FEED_PAUSE_MS = 1_500;
const KEEP_ARTICLES_DAYS = 30;
// An article the owner voted on is kept longer: the taste is learned from it.
const KEEP_VOTED_DAYS = 180;
const TASTE_ROWS = 300;
// The morning digest is for the morning: a bridge that was down all day does not send it at midnight.
const DIGEST_LATEST_HOUR = 21;
const USER_AGENT = 'ntlstl-bridge-habr-digest/1 (personal reading list)';
// A feed is ~40 items, normally well under 1 MB; anything far bigger is not a feed, and is not read into memory.
const MAX_FEED_BYTES = 4 * 1024 * 1024;
// Redirects are followed by hand and only within Habr: a feed URL must never lead the backend to another host (its LAN, the metadata service…).
const MAX_REDIRECTS = 3;
const FEED_HOSTS = new Set(['habr.com', 'www.habr.com']);
// A chat id for /habr_chat: a numeric id (groups are negative) or a public @username.
const CHAT_ID_RE = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/;
const SETTINGS_ID = 1;

export interface Feed {
  /** `hub:<slug>` or `top`: what the articles of this feed are marked with. */
  source: string;
  url: string;
}

export type DigestOutcome = 'sent' | 'empty' | 'failed' | 'off' | 'busy';

function utc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** The body as text, refusing one longer than `max` bytes (checked on the header and while reading, so a lying header does not help). */
export async function readCapped(
  response: Response,
  max: number,
): Promise<string> {
  const declared = Number(response.headers.get('content-length'));

  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel();
    throw new Error(`feed too large: ${declared} bytes`);
  }

  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error(`feed too large: over ${max} bytes`);
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks).toString('utf8');
}

// The Habr digest: reads the feeds of the chosen hubs (and the daily top) every half hour, keeps what it has not shown yet, and once a morning picks the best
// few for the owner's topics and sends them to the bound Telegram chat. Pool: each feed is its own source — one that does not answer is skipped and
// the others still feed the digest; if Habr as a whole is out, the digest of the day is simply smaller or empty and /habr says since when. Only the
// leader site works (@LeaderOnly), the «sent today» mark is in the database, so a restart or a change of leader neither repeats nor loses a morning.
@Injectable()
export class HabrService implements OnModuleInit {
  private readonly logger = new Logger(HabrService.name);
  private fetching = false;
  private sending = false;
  // In memory, like DriftService's: a restart may repeat a message once; otherwise each kind (`send:<date>`, `empty:<date>`) is told once a day.
  private told = new Set<string>();
  private sourceErrors: Record<string, string> = {};

  constructor(
    @InjectRepository(HabrSettings)
    private readonly settingsRepo: Repository<HabrSettings>,
    @InjectRepository(HabrArticle)
    private readonly articles: Repository<HabrArticle>,
    private readonly telegram: TelegramService,
    private readonly notifier: NotifyService,
    @Optional() private readonly chats?: TelegramChatsService,
    @Optional() private readonly commands?: TelegramCommandRegistry,
    @Optional() private readonly llm?: HabrLlmService,
    @Optional() private readonly callbacks?: TelegramCallbackRegistry,
  ) {}

  onModuleInit(): void {
    this.callbacks?.register('habr', (rest) => this.feedbackCallback(rest));

    const reg = this.commands;

    if (!reg) return;

    reg.register('/habr', () => this.statusText());
    reg.register('/habr_now', () => this.nowCommand());
    reg.register('/habr_chat', (args) => this.chatCommand(args));
    reg.register('/habr_stop', (args) => this.stopCommand(args, true));
    reg.register('/habr_unstop', (args) => this.stopCommand(args, false));
    reg.register('/habr_on', () => this.enabledCommand(true));
    reg.register('/habr_off', () => this.enabledCommand(false));
    reg.register('/habr_llm', (args) => this.llmCommand(args));
    reg.register('/habr_taste', (args) => this.tasteCommand(args));
  }

  async settings(): Promise<HabrSettings> {
    const known = await this.settingsRepo.findOne({
      where: { id: SETTINGS_ID },
    });

    if (known) return known;

    return this.settingsRepo.save(
      this.settingsRepo.create({
        id: SETTINGS_ID,
        enabled: true,
        chatId: null,
        chatTitle: null,
        digestHour: DEFAULT_DIGEST_HOUR,
        timezone: DEFAULT_TIMEZONE,
        digestSize: DEFAULT_DIGEST_SIZE,
        topics: DEFAULT_TOPICS,
        stopWords: DEFAULT_STOP_WORDS,
        lastDigestDate: null,
        lastDigestAt: null,
        lastFetchAt: null,
        lastError: null,
        llmEnabled: true,
        llmModels: DEFAULT_LLM_MODELS,
        llmStatus: null,
      }),
    );
  }

  /** Every hub of every topic, once, and the daily top. */
  feeds(settings: HabrSettings): Feed[] {
    const hubs = [...new Set(settings.topics.flatMap((topic) => topic.hubs))];

    return [
      ...hubs.map((hub) => ({
        source: `hub:${hub}`,
        url: `https://habr.com/ru/rss/hubs/${hub}/articles/?fl=ru`,
      })),
      {
        source: 'top',
        url: 'https://habr.com/ru/rss/articles/top/daily/?fl=ru',
      },
    ];
  }

  private async fetchFeed(feed: Feed): Promise<HabrItem[]> {
    const signal = AbortSignal.timeout(FEED_TIMEOUT_MS);
    let url = new URL(feed.url);

    for (let hop = 0; ; hop += 1) {
      if (url.protocol !== 'https:' || !FEED_HOSTS.has(url.hostname)) {
        throw new Error(`not a Habr address: ${url.host}`);
      }

      const response = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/rss+xml, text/xml',
        },
        signal,
        redirect: 'manual',
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');

        await response.body?.cancel();
        if (!location || hop >= MAX_REDIRECTS) {
          throw new Error(`HTTP ${response.status}: too many redirects`);
        }
        url = new URL(location, url);
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status}`);
      }

      return parseHabrRss(await readCapped(response, MAX_FEED_BYTES));
    }
  }

  @Interval(FETCH_EVERY_MS)
  @LeaderOnly()
  async fetchTick(): Promise<void> {
    try {
      await this.fetchAll();
    } catch (error) {
      this.logger.warn(`Habr fetch failed: ${String(error)}`);
    }
  }

  /** One round over every feed. A feed that fails is skipped and named; the others still count. */
  async fetchAll(
    now = new Date(),
    pauseMs = FEED_PAUSE_MS,
  ): Promise<{ feeds: number; failed: string[]; added: number }> {
    if (this.fetching) return { feeds: 0, failed: [], added: 0 };

    this.fetching = true;

    try {
      const settings = await this.settings();

      if (!settings.enabled) return { feeds: 0, failed: [], added: 0 };

      const feeds = this.feeds(settings);
      const failed: string[] = [];
      let added = 0;

      for (const [index, feed] of feeds.entries()) {
        if (index > 0 && pauseMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, pauseMs));
        }

        try {
          added += await this.store(
            await this.fetchFeed(feed),
            feed.source,
            now,
          );
          delete this.sourceErrors[feed.source];
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);

          failed.push(feed.source);
          this.sourceErrors[feed.source] = reason;
          this.logger.warn(`Habr feed ${feed.source}: ${reason}`);
        }
      }

      if (failed.length < feeds.length) {
        settings.lastFetchAt = now;
        await this.settingsRepo.save(settings);
      }

      await this.articles.delete({
        firstSeenAt: LessThan(
          new Date(now.getTime() - KEEP_ARTICLES_DAYS * 86_400_000),
        ),
        feedback: IsNull(),
      });
      await this.articles.delete({
        firstSeenAt: LessThan(
          new Date(now.getTime() - KEEP_VOTED_DAYS * 86_400_000),
        ),
      });

      return { feeds: feeds.length, failed, added };
    } finally {
      this.fetching = false;
    }
  }

  private async store(
    items: HabrItem[],
    source: string,
    now: Date,
  ): Promise<number> {
    if (items.length === 0) return 0;

    const known = new Map(
      (
        await this.articles.find({
          where: { id: In(items.map((item) => item.id)) },
        })
      ).map((article) => [article.id, article]),
    );
    const fresh: HabrArticle[] = [];
    const touched: HabrArticle[] = [];

    for (const item of items) {
      const existing = known.get(item.id);

      if (existing) {
        if (!existing.sources.includes(source)) {
          existing.sources = [...existing.sources, source];
          touched.push(existing);
        }
        continue;
      }

      fresh.push(
        this.articles.create({
          id: item.id,
          title: item.title,
          link: item.link,
          author: item.author?.slice(0, 100) ?? null,
          tags: item.tags,
          preview: item.preview,
          publishedAt: item.publishedAt,
          sources: [source],
          status: 'new',
          firstSeenAt: now,
          sentAt: null,
          score: null,
          llmScore: null,
          llmReason: null,
          llmModel: null,
          feedback: null,
          feedbackAt: null,
        }),
      );
    }

    if (fresh.length + touched.length > 0) {
      await this.articles.save([...fresh, ...touched]);
    }

    return fresh.length;
  }

  // ---- the morning digest

  private localParts(
    now: Date,
    timeZone: string,
  ): { date: string; hour: number } {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const get = (type: string) =>
      parts.find((part) => part.type === type)?.value ?? '';

    return {
      date: `${get('year')}-${get('month')}-${get('day')}`,
      hour: Number(get('hour')),
    };
  }

  /** Due when it is past the digest hour (and before the evening) in the owner's time zone and today's has not gone out. */
  digestDue(settings: HabrSettings, now: Date): boolean {
    if (!settings.enabled) return false;

    const { date, hour } = this.localParts(now, settings.timezone);

    return (
      settings.lastDigestDate !== date &&
      hour >= settings.digestHour &&
      hour < DIGEST_LATEST_HOUR
    );
  }

  @Interval(DIGEST_CHECK_EVERY_MS)
  @LeaderOnly()
  async digestTick(): Promise<void> {
    try {
      const now = new Date();
      const settings = await this.settings();

      if (!this.digestDue(settings, now)) return;

      // Nothing read yet today (a fresh start, or Habr not answering since the night): read now, then pick.
      if (
        !settings.lastFetchAt ||
        now.getTime() - settings.lastFetchAt.getTime() > FETCH_EVERY_MS * 2
      ) {
        await this.fetchAll(now);
      }

      const outcome = await this.sendDigest(now);

      if (outcome === 'failed') await this.tellFailureOnce(now);
      else if (outcome === 'empty') await this.tellUnreadableOnce(now);
    } catch (error) {
      this.logger.warn(`Habr digest failed: ${String(error)}`);
    }
  }

  async candidates(
    settings: HabrSettings,
    now: Date,
    taste?: Taste,
  ): Promise<Scored[]> {
    const since = new Date(now.getTime() - MAX_AGE_HOURS * 3_600_000);
    // Only what is still young enough: older «new» rows wait for the cleanup and are not read every morning.
    const rows = await this.articles.find({
      where: { status: 'new', publishedAt: MoreThanOrEqual(since) },
    });
    const scored: Scored[] = [];

    for (const row of rows) {
      const entry = scoreCandidate(
        {
          item: {
            id: row.id,
            title: row.title,
            link: row.link,
            author: row.author,
            tags: row.tags,
            preview: row.preview,
            publishedAt: row.publishedAt,
          },
          sources: row.sources,
        },
        settings,
        now,
      );

      if (entry) {
        // What the owner's votes say about this article's tags and author moves its topic score a little (−3…+3).
        const nudged = taste
          ? {
              ...entry,
              score: Math.max(
                0,
                Math.round((entry.score + affinity(row, taste)) * 100) / 100,
              ),
            }
          : entry;

        scored.push(
          row.llmScore !== null && row.llmModel
            ? {
                ...nudged,
                rating: {
                  score: row.llmScore,
                  why: row.llmReason ?? '',
                  model: row.llmModel,
                },
              }
            : nudged,
        );
      }
    }

    return scored;
  }

  /** What the owner's votes on earlier digests say; empty when there are none. */
  async taste(): Promise<Taste> {
    const voted = await this.articles.find({
      where: { feedback: Not(IsNull()) },
      order: { feedbackAt: 'DESC' },
      take: TASTE_ROWS,
    });

    return learnTaste(
      voted.map((row) => ({
        title: row.title,
        tags: row.tags,
        author: row.author,
        feedback: row.feedback ?? 0,
      })),
    );
  }

  /** `up:<id>` / `down:<id>` from the buttons under a digest. The same button again takes the vote back. The answer is the toast on the button. */
  async feedbackCallback(rest: string): Promise<string> {
    const match = /^(up|down):(\d{1,10})$/.exec(rest);

    if (!match) return 'Не понял кнопку';

    const row = await this.articles.findOne({
      where: { id: Number(match[2]) },
    });

    if (!row) return 'Эта статья уже удалена из памяти';

    const vote = match[1] === 'up' ? 1 : -1;
    const same = row.feedback === vote;
    const short =
      row.title.length > 60 ? `${row.title.slice(0, 59)}…` : row.title;

    await this.articles.update(
      { id: row.id },
      same
        ? { feedback: null, feedbackAt: null }
        : { feedback: vote, feedbackAt: new Date() },
    );

    if (same) return `Отметка снята: «${short}»`;

    return vote > 0
      ? `👍 Учту: больше такого. «${short}»`
      : `👎 Учту: меньше такого. «${short}»`;
  }

  /**
   * The candidates with a model's rating blended into their score. The best by topic (LLM_BATCH of them) that are not rated yet are put to the models in one
   * question; ratings are kept on the articles, so a digest that is sent again does not ask again. No rating at all (off, every model failed) = the
   * candidates are returned as they were, scored by topic alone. The status of the attempt is kept for /habr.
   */
  async rated(
    settings: HabrSettings,
    candidates: Scored[],
    taste?: Taste,
  ): Promise<Scored[]> {
    if (!settings.llmEnabled || !this.llm || candidates.length === 0) {
      return candidates;
    }

    const best = [...candidates]
      .sort((a, b) => b.score - a.score || b.item.id - a.item.id)
      .slice(0, LLM_BATCH);
    const unrated = best.filter((entry) => !entry.rating);
    const byId = new Map(candidates.map((entry) => [entry.item.id, entry]));
    let status: string | null = null;

    if (unrated.length > 0) {
      const items: LlmItem[] = unrated.map((entry) => ({
        id: entry.item.id,
        title: entry.item.title,
        tags: entry.item.tags,
        preview: entry.item.preview,
        top: entry.top === true,
      }));
      const result = await this.llm.rate(
        settings.llmModels,
        settings.topics,
        settings.stopWords,
        items,
        undefined,
        taste ? { liked: taste.liked, disliked: taste.disliked } : undefined,
      );

      status = result.status;

      for (const [id, rating] of result.ratings) {
        const entry = byId.get(id);

        if (!entry || !result.model) continue;

        entry.rating = { ...rating, model: result.model };
        await this.articles.update(
          { id },
          {
            llmScore: rating.score,
            llmReason: rating.why || null,
            llmModel: result.model,
          },
        );
      }
    }

    if (status !== null && status !== settings.llmStatus) {
      settings.llmStatus = status;
      await this.settingsRepo.save(settings);
    }

    if (!candidates.some((entry) => entry.rating)) return candidates;

    return candidates.map((entry) => ({
      ...entry,
      base: entry.score,
      score: blendScore(entry.score, entry.rating ?? null),
    }));
  }

  /**
   * Picks and sends. `force` (/habr_now) ignores the hour and the «already today» mark and does not set it, so the morning digest still goes.
   * A send that fails leaves everything as it was: the next tick tries again.
   */
  async sendDigest(now = new Date(), force = false): Promise<DigestOutcome> {
    if (this.sending) return 'busy';

    this.sending = true;

    try {
      const settings = await this.settings();

      if (!settings.enabled && !force) return 'off';

      const taste = await this.taste();
      const picked = pickDigest(
        await this.rated(
          settings,
          await this.candidates(settings, now, taste),
          taste,
        ),
        settings.digestSize,
      );
      const { date } = this.localParts(now, settings.timezone);

      if (picked.length === 0) {
        // Nothing to send because Habr is not readable right now: the day stays open, the next tick reads again (until the evening cut-off).
        // Nothing to send although every feed was read: the day is closed — there is simply nothing for the owner today.
        if (!force && Object.keys(this.sourceErrors).length === 0) {
          settings.lastDigestDate = date;
          await this.settingsRepo.save(settings);
        }

        return 'empty';
      }

      const target = settings.chatId ?? this.telegram.chatId();

      if (!target) {
        settings.lastError = 'не задан чат: ни /habr_chat, ни TELEGRAM_CHAT_ID';
        await this.settingsRepo.save(settings);

        return 'failed';
      }

      let text = formatDigest(picked, settings.topics, now, settings.timezone);

      if (!settings.chatId) {
        text +=
          '\n\nОтдельный чат не привязан — подборка пришла сюда. Привязать: /habr_chat';
      }

      const result = await this.telegram.request('sendMessage', {
        chat_id: target,
        text,
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: digestKeyboard(picked) },
      });

      if (!result.ok) {
        settings.lastError = result.reason.slice(0, 300);
        await this.settingsRepo.save(settings);

        return 'failed';
      }

      for (const entry of picked) {
        await this.articles.update(
          { id: entry.item.id },
          { status: 'sent', sentAt: now, score: entry.score },
        );
      }
      settings.lastError = null;
      settings.lastDigestAt = now;
      if (!force) settings.lastDigestDate = date;
      await this.settingsRepo.save(settings);

      return 'sent';
    } finally {
      this.sending = false;
    }
  }

  /** true the first time a key is seen; keys of earlier days are forgotten so the set stays small. */
  private tellOnce(key: string): boolean {
    if (this.told.has(key)) return false;

    const day = key.slice(key.indexOf(':') + 1);

    for (const old of this.told) {
      if (!old.endsWith(day)) this.told.delete(old);
    }
    this.told.add(key);

    return true;
  }

  // Visible failures: the owner hears about a digest that cannot be sent, and about Habr not being readable, once a day each.
  private async tellFailureOnce(now: Date): Promise<void> {
    const settings = await this.settings();
    const { date } = this.localParts(now, settings.timezone);
    if (!this.tellOnce(`send:${date}`)) return;

    await this.notifier.send(
      `Подборка Хабра не отправляется: ${settings.lastError ?? 'неизвестная причина'}. Повторю через 5 минут; чат: /habr_chat`,
    );
  }

  private async tellUnreadableOnce(now: Date): Promise<void> {
    const settings = await this.settings();
    const { date } = this.localParts(now, settings.timezone);
    const failing = Object.keys(this.sourceErrors).length;

    if (failing === 0 || !this.tellOnce(`empty:${date}`)) return;

    await this.notifier.send(
      `Подборка Хабра пуста: не читаются ленты (${failing}): ${Object.entries(
        this.sourceErrors,
      )
        .slice(0, 3)
        .map(([source, reason]) => `${source} — ${reason}`)
        .join('; ')}`,
    );
  }

  // ---- Telegram commands (the owner's chat only; TelegramCommandsService has already checked)

  async statusText(): Promise<string> {
    const settings = await this.settings();
    const waiting = await this.articles.count({ where: { status: 'new' } });
    const chat = settings.chatId
      ? `${settings.chatTitle ?? settings.chatId}`
      : 'не привязан (подборка идёт в этот чат)';
    const failing = Object.keys(this.sourceErrors);
    const [likes, dislikes] = await Promise.all([
      this.articles.count({ where: { feedback: 1 } }),
      this.articles.count({ where: { feedback: -1 } }),
    ]);
    const lines = [
      `📰 Хабр: ${settings.enabled ? 'включён' : 'выключен'}`,
      `Чат подборки: ${chat}`,
      `Утром в ${String(settings.digestHour).padStart(2, '0')}:00 (${settings.timezone}), ${settings.digestSize} статей`,
      `Темы: ${settings.topics.map((topic) => topic.label).join(', ')}`,
      `Исключено: ${settings.stopWords.join(', ')}`,
      `Прочитано лент: последний раз ${settings.lastFetchAt ? utc(settings.lastFetchAt) : 'ещё не читал'}; ждут отбора: ${waiting}`,
      `Оценка моделью: ${settings.llmEnabled ? `вкл, модели по порядку: ${settings.llmModels.join(' → ')}` : 'выкл (по темам)'}`,
      ...(settings.llmEnabled && settings.llmStatus
        ? [`Последняя оценка: ${settings.llmStatus}`]
        : []),
      `Отметки под подборками: 👍 ${likes} · 👎 ${dislikes}${likes + dislikes > 0 ? ' (/habr_taste)' : ''}`,
      `Последняя подборка: ${settings.lastDigestAt ? utc(settings.lastDigestAt) : 'ещё не было'}`,
    ];

    if (failing.length > 0)
      lines.push(`Не читаются ленты: ${failing.join(', ')}`);
    if (settings.lastError)
      lines.push(`Ошибка отправки: ${settings.lastError}`);
    lines.push(
      '',
      '/habr_now — прислать подборку сейчас',
      '/habr_chat [id|off] — чат подборки',
      '/habr_stop слово — не показывать (слово* — по началу); /habr_unstop слово',
      '/habr_llm [on|off|модели через пробел] — оценка статей моделью',
      '/habr_taste [reset] — чему научился по 👍/👎',
      '/habr_on, /habr_off',
    );

    return lines.join('\n');
  }

  private async nowCommand(): Promise<string> {
    const settings = await this.settings();

    await this.fetchAll(new Date(), 500);

    const outcome = await this.sendDigest(new Date(), true);
    const where = settings.chatId
      ? (settings.chatTitle ?? settings.chatId)
      : 'этот чат';

    if (outcome === 'sent') return `Отправил подборку: ${where}.`;
    if (outcome === 'empty') return 'Подходящих статей за последние сутки нет.';
    if (outcome === 'busy') {
      return 'Подборка уже собирается (модель оценивает статьи, это до нескольких минут) — придёт сама.';
    }

    return `Не отправилось: ${(await this.settings()).lastError ?? 'причина неизвестна'}`;
  }

  private async chatCommand(args: string): Promise<string> {
    const settings = await this.settings();
    const arg = args.trim();

    if (arg === 'off') {
      settings.chatId = null;
      settings.chatTitle = null;
      await this.settingsRepo.save(settings);

      return 'Отдельный чат отвязан: подборка будет приходить в этот чат.';
    }

    if (arg) {
      if (!CHAT_ID_RE.test(arg)) {
        return `«${arg.slice(0, 40)}» не похоже на id чата. Нужно число (у групп — с минусом, например /habr_chat -5551409437) или @имя канала.`;
      }

      const known = (await this.chats?.list())?.find(
        (chat) => chat.chatId === arg,
      );
      const probe = await this.telegram.request('sendMessage', {
        chat_id: arg,
        text: '✅ Сюда будет приходить утренняя подборка статей с Хабра.',
        disable_web_page_preview: true,
      });

      if (!probe.ok) {
        return `Не получилось написать в чат ${arg}: ${probe.reason}. Бот должен быть в этом чате (в канале — администратором).`;
      }

      settings.chatId = arg;
      settings.chatTitle = known?.title ?? null;
      await this.settingsRepo.save(settings);

      return `Готово: подборка будет приходить в «${known?.title ?? arg}». /habr_now — проверить.`;
    }

    const seen = ((await this.chats?.list()) ?? []).filter(
      (chat) =>
        chat.botStatus === 'member' ||
        chat.botStatus === 'administrator' ||
        chat.botStatus === 'creator',
    );
    const lines = [
      settings.chatId
        ? `Сейчас: ${settings.chatTitle ?? settings.chatId} (${settings.chatId}). /habr_chat off — отвязать.`
        : 'Отдельный чат не привязан.',
    ];

    if (seen.length > 0) {
      lines.push(
        'Где бот состоит:',
        ...seen.map(
          (chat) => `• ${chat.title ?? chat.type} — /habr_chat ${chat.chatId}`,
        ),
      );
    } else {
      lines.push(
        'Бот пока не видел ни одной группы или канала. Создайте группу, добавьте в неё бота (в канале — администратором) и повторите /habr_chat; или пришлите id чата: /habr_chat -100…',
      );
    }

    return lines.join('\n');
  }

  private async stopCommand(args: string, add: boolean): Promise<string> {
    const word = args.trim().toLowerCase();

    if (!word || word.length > 60)
      return `Пришлите слово: /habr_${add ? '' : 'un'}stop слово (слово* — по началу).`;

    const settings = await this.settings();
    const has = settings.stopWords.includes(word);

    if (add === has) {
      return add
        ? `«${word}» уже в исключениях.`
        : `«${word}» не было в исключениях.`;
    }

    settings.stopWords = add
      ? [...settings.stopWords, word]
      : settings.stopWords.filter((existing) => existing !== word);
    await this.settingsRepo.save(settings);

    return add
      ? `Не показываю статьи со словом «${word}».`
      : `Снова показываю «${word}».`;
  }

  private async tasteCommand(args: string): Promise<string> {
    if (args.trim().toLowerCase() === 'reset') {
      await this.articles.update(
        { feedback: Not(IsNull()) },
        { feedback: null, feedbackAt: null },
      );

      return 'Все отметки 👍/👎 сброшены: подборка снова по темам и модели.';
    }

    const taste = await this.taste();

    if (taste.likes + taste.dislikes === 0) {
      return 'Отметок пока нет. Под каждой подборкой есть кнопки 👍/👎 — по ним я пойму, что вам интересно.';
    }

    const { liked, disliked } = strongest(taste);
    const lines = [`Отметок: 👍 ${taste.likes} · 👎 ${taste.dislikes}.`];

    if (liked.length > 0) lines.push(`Больше: ${liked.join(', ')}`);
    if (disliked.length > 0) lines.push(`Меньше: ${disliked.join(', ')}`);
    lines.push(
      'Теги и авторы сдвигают оценку статьи до ±3, примеры отметок идут в вопрос модели. /habr_taste reset — забыть всё.',
    );

    return lines.join('\n');
  }

  private async llmCommand(args: string): Promise<string> {
    const settings = await this.settings();
    const arg = args.trim().toLowerCase();
    const show = () =>
      `Оценка моделью: ${settings.llmEnabled ? 'включена' : 'выключена'}; модели по порядку: ${settings.llmModels.join(' → ')}.\nДоступно: ${LLM_MODEL_CHOICES.join(', ')}. Пример: /habr_llm haiku deepseek`;

    if (!arg) return show();

    if (arg === 'on' || arg === 'off') {
      settings.llmEnabled = arg === 'on';
      await this.settingsRepo.save(settings);

      return arg === 'on'
        ? 'Оценка моделью включена.'
        : 'Оценка моделью выключена: подборка по темам.';
    }

    const models = [...new Set(arg.split(/[\s,]+/).filter(Boolean))];
    const unknown = models.filter(
      (model) => !LLM_MODEL_CHOICES.includes(model),
    );

    if (models.length === 0 || unknown.length > 0) {
      return `Не знаю модель: ${unknown.join(', ') || arg}. Доступно: ${LLM_MODEL_CHOICES.join(', ')}.`;
    }

    settings.llmModels = models;
    settings.llmEnabled = true;
    await this.settingsRepo.save(settings);

    return `Модели оценки по порядку: ${models.join(' → ')}. Если первая не ответит, спрошу следующую; если не ответит ни одна — подборка по темам.`;
  }

  private async enabledCommand(enabled: boolean): Promise<string> {
    const settings = await this.settings();

    settings.enabled = enabled;
    await this.settingsRepo.save(settings);

    return enabled ? 'Подборка Хабра включена.' : 'Подборка Хабра выключена.';
  }
}
