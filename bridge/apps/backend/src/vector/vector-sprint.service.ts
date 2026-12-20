import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { learnTaste } from '../habr/habr-learn';
import { HabrArticle } from '../habr/entities/habr-article.entity';
import { LeaderOnly } from '../leader/leader-only.decorator';
import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
} from '../loop/telegram-callbacks';
import { NotifyService } from '../telegram/notify.service';
import { TelegramService } from '../telegram/telegram.service';
import { VectorSprintItem } from './entities/vector-sprint-item.entity';
import { VectorSprint } from './entities/vector-sprint.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import {
  type Candidate,
  pickItems,
  seenKey,
  targetSkills,
} from './sprint-pick';
import {
  type HabrRow,
  githubRepoCandidates,
  habrCandidates,
} from './sprint-sources';
import { topicsOf } from './sprint-topics';
import {
  type ItemView,
  practiceOf,
  sprintKeyboard,
  sprintText,
  statsText,
  summaryText,
  whyText,
} from './sprint-text';
import { MAX_SPRINT_ITEMS, MIN_SPRINT_ITEMS } from './vector-defaults';
import { VectorForecastService } from './vector-forecast.service';
import { VectorProfileService } from './vector-profile.service';
import { VectorService } from './vector.service';
import { WEEKDAY_TITLES, localParts, parseWeekday, weekKey } from './week';

const CHECK_EVERY_MS = 30 * 60_000;
const PROFILE_RETRY_MS = 6 * 60 * 60_000;
const ARCHIVE_DAYS = 30;
const HABR_PREFILTER = 60;
const SUMMARY_FROM_HOUR = 18;
const SPRINT_UNTIL_HOUR = 22;
const LAST_CATCH_UP_WEEKDAY = 5;
const STATS_WEEKS = 4;
const MIN_ITEMS = MIN_SPRINT_ITEMS;
const MAX_ITEMS = MAX_SPRINT_ITEMS;

export type SprintOutcome =
  | { status: 'sent'; sprintId: number }
  | { status: 'exists' | 'no-targets' | 'failed'; reason: string };

// Weekly sprints (VECTOR-PLAN.md, stage 4): a few things to read and one to practise, aimed at the gaps the latest forecast found. Material comes from a
// pool of two (Habr's archive, GitHub) — one failing costs the sprint its share, both failing leaves the practice item; the owner's 👍/👎 on earlier
// sprints feed the same taste model as the Habr digest; what was offered is never offered again. One sprint per ISO week (the row's `weekKey` is unique,
// so a restart or a new leader never sends two); a Sunday summary says what was done. Sent to /vector_chat's chat (or the owner's own).
@Injectable()
export class VectorSprintService implements OnModuleInit {
  private readonly logger = new Logger(VectorSprintService.name);
  private running = false;
  private told = new Set<string>();

  constructor(
    private readonly vector: VectorService,
    private readonly forecast: VectorForecastService,
    private readonly profile: VectorProfileService,
    private readonly telegram: TelegramService,
    @InjectRepository(VectorSprint)
    private readonly sprints: Repository<VectorSprint>,
    @InjectRepository(VectorSprintItem)
    private readonly items: Repository<VectorSprintItem>,
    @InjectRepository(VectorSkill)
    private readonly skills: Repository<VectorSkill>,
    @InjectRepository(HabrArticle)
    private readonly articles: Repository<HabrArticle>,
    @Optional() private readonly notifier?: NotifyService,
    @Optional() private readonly commands?: TelegramCommandRegistry,
    @Optional() private readonly callbacks?: TelegramCallbackRegistry,
  ) {}

  onModuleInit(): void {
    this.vector.addStatusSection(() => this.statusLines());
    this.callbacks?.register('vsp', (rest) => this.buttonCallback(rest));

    const reg = this.commands;

    if (!reg) return;

    reg.register('/vector_sprint', () => this.showCommand());
    reg.register('/vector_sprint_now', () => this.nowCommand());
    reg.register('/vector_sprint_plan', (args) => this.planCommand(args));
  }

  // ---- the material

  private async habrPool(words: string[], now: Date): Promise<Candidate[]> {
    if (words.length === 0) return [];

    const patterns = words.map((word) => `%${word.replace(/[%_\\]/g, '')}%`);
    const since = new Date(now.getTime() - ARCHIVE_DAYS * 86_400_000);
    // Articles the Habr digest already sent were seen by the owner: only the rest are new to them.
    const rows = await this.articles
      .createQueryBuilder('a')
      .where('a."publishedAt" > :since', { since })
      .andWhere('a."sentAt" IS NULL')
      .andWhere(
        '(a.title ILIKE ANY(:pats) OR a."tags"::text ILIKE ANY(:pats))',
        { pats: patterns },
      )
      .orderBy('a."publishedAt"', 'DESC')
      .limit(HABR_PREFILTER)
      .getMany();

    return habrCandidates(
      rows.map((row): HabrRow => ({
        id: row.id,
        title: row.title,
        link: row.link,
        tags: row.tags ?? [],
        author: row.author,
      })),
      words,
    );
  }

  // ---- building a sprint

  // What a sprint stands on — the profile and the forecast — is made here when it is missing, so the owner never has to run a command first. A profile is
  // read at most once in 6 hours (the hourly tick would otherwise read GitHub again and again while there is nothing to read); a forecast only needs a profile.
  private async inputs(now: Date): Promise<{
    forecast: Awaited<ReturnType<VectorForecastService['latest']>>;
    profile: VectorSkill[];
  }> {
    let profile = await this.skills.find();
    const settings = await this.vector.settings();

    if (
      profile.length === 0 &&
      settings.githubLogins.length > 0 &&
      (!settings.lastSyncAt ||
        now.getTime() - settings.lastSyncAt.getTime() > PROFILE_RETRY_MS)
    ) {
      try {
        await this.profile.refresh();
        profile = await this.skills.find();
      } catch (error) {
        this.logger.warn(
          `Vector sprint: profile read failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    let forecast = await this.forecast.latest();

    if (forecast.lines.length === 0 && profile.length > 0) {
      try {
        await this.forecast.forecast(now);
        forecast = await this.forecast.latest();
      } catch (error) {
        this.logger.warn(
          `Vector sprint: forecast failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return { forecast, profile };
  }

  async build(now = new Date()): Promise<SprintOutcome> {
    const settings = await this.vector.settings();
    const week = weekKey(localParts(now, settings.timezone).date);
    const existing = await this.sprints.findOne({ where: { weekKey: week } });

    if (existing?.sentAt) {
      return {
        status: 'exists',
        reason: `спринт недели ${week} уже отправлен`,
      };
    }

    const wanted = Math.min(
      MAX_ITEMS,
      Math.max(MIN_ITEMS, settings.sprintItems),
    );
    const { forecast, profile } = await this.inputs(now);
    const targets = targetSkills(
      forecast.lines,
      profile.map((row) => ({
        skillId: row.skillId,
        level: row.level,
        confidence: row.confidence,
      })),
      wanted - 1,
    );

    if (targets.length === 0) {
      return {
        status: 'no-targets',
        reason:
          'пока нет данных о ваших навыках: профиль строится по GitHub и по вашим ответам на вопросы интервью, и подобрать не по чему',
      };
    }

    const history = await this.items.find({ order: { id: 'DESC' } });
    const seen = new Set(history.map((row) => seenKey(row.source, row.ref)));
    const taste = learnTaste(
      history
        .filter((row) => row.feedback !== null)
        .map((row) => ({
          title: row.title,
          tags: row.tags ?? [],
          author: row.author,
          feedback: row.feedback as number,
        })),
    );
    const { tokens } = await this.profile.githubTokens();
    const pool = new Map<string, Candidate[]>();
    const errors: string[] = [];

    for (const target of targets) {
      const topics = topicsOf(target.skillId);
      const found: Candidate[] = [];

      try {
        found.push(...(await this.habrPool(topics.habr, now)));
      } catch (error) {
        errors.push(
          `Habr — ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      try {
        found.push(
          ...(await githubRepoCandidates(
            topics.github.slice(0, 2),
            now,
            tokens,
          )),
        );
      } catch (error) {
        errors.push(
          `GitHub — ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      pool.set(target.skillId, found);
    }

    const picked = pickItems(targets, pool, taste, seen);
    const practice = practiceOf(targets[0]);
    const rows: Array<Omit<VectorSprintItem, 'id' | 'sprintId'>> = picked.map(
      (entry, index) => ({
        position: index + 1,
        kind: entry.candidate.kind,
        source: entry.candidate.source,
        ref: entry.candidate.ref.slice(0, 120),
        skillId: entry.target.skillId,
        title: entry.candidate.title,
        url: entry.candidate.url,
        minutes: entry.candidate.minutes,
        tags: entry.candidate.tags,
        author: entry.candidate.author,
        why: whyText(entry.target),
        feedback: null,
        doneAt: null,
      }),
    );

    rows.push({
      position: rows.length + 1,
      kind: 'practice',
      source: 'rules',
      ref: `practice:${targets[0].skillId}:${week}`,
      skillId: targets[0].skillId,
      title: practice.title,
      url: null,
      minutes: practice.minutes,
      tags: [],
      author: null,
      why: whyText(targets[0]),
      feedback: null,
      doneAt: null,
    });

    const chatId = settings.chatId ?? this.telegram.chatId();

    if (!chatId) {
      return {
        status: 'failed',
        reason: 'не задан чат: ни /vector_chat, ни TELEGRAM_CHAT_ID',
      };
    }

    const sprint =
      existing ??
      (await this.sprints.save(
        this.sprints.create({
          weekKey: week,
          sentAt: null,
          summarySentAt: null,
          targets: targets.map((t) => t.skillId),
        }),
      ));

    await this.items.delete({ sprintId: sprint.id });

    const saved = await this.items.save(
      rows.map((row) => this.items.create({ ...row, sprintId: sprint.id })),
    );
    const views = saved.map(viewOf);
    const notes = [...new Set(errors)].map((error) => `⚠️ ${error}`);

    if (picked.length === 0) {
      notes.push(
        'Материал не нашёлся ни в одном источнике — сегодня только практика.',
        'ЧТО СДЕЛАТЬ: проверьте доступ бриджа к GitHub и Habr (страница VPN); подобрать заново: /vector_sprint_now после следующей недели или /vector_sprint_plan.',
      );
    }

    const result = await this.telegram.request('sendMessage', {
      chat_id: chatId,
      text: sprintText(views, week, notes),
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: sprintKeyboard(views) },
    });

    if (!result.ok) {
      // Taken back, so the next tick builds it again (a different pick is fine: nothing was seen yet).
      await this.items.delete({ sprintId: sprint.id });
      await this.sprints.delete({ id: sprint.id });

      return {
        status: 'failed',
        reason: `Telegram не принял сообщение: ${result.reason}`.slice(0, 300),
      };
    }

    sprint.sentAt = now;
    await this.sprints.save(sprint);

    return { status: 'sent', sprintId: sprint.id };
  }

  // ---- the schedule

  @Interval(CHECK_EVERY_MS)
  @LeaderOnly()
  async tick(now = new Date()): Promise<void> {
    if (this.running) return;

    const settings = await this.vector.settings();

    if (!settings.enabled || !settings.sprintEnabled) return;

    this.running = true;

    try {
      const local = localParts(now, settings.timezone);
      const week = weekKey(local.date);
      const current = await this.sprints.findOne({ where: { weekKey: week } });

      const onDay =
        local.weekday === settings.sprintWeekday &&
        local.hour >= settings.sprintHour;
      const catchUp =
        local.weekday > settings.sprintWeekday &&
        local.weekday <= LAST_CATCH_UP_WEEKDAY &&
        local.hour >= settings.sprintHour;

      if (
        !current?.sentAt &&
        (onDay || catchUp) &&
        local.hour < SPRINT_UNTIL_HOUR
      ) {
        const outcome = await this.build(now);

        if (outcome.status === 'no-targets' || outcome.status === 'failed') {
          if (!this.told.has(week)) {
            this.told.add(week);
            await this.notifier?.send(
              `Vector: спринт недели ${week} не отправлен — ${outcome.reason}.\n\nЧТО СДЕЛАТЬ: ответьте на вопросы интервью, которые приходят сюда сами (получить вопрос сразу: /vector_ask), и проверьте аккаунт GitHub: /vector_github. Остальное — чтение профиля, прогноз и подбор — бот сделает сам, спринт придёт без команд.`,
            );
          }
        }

        return;
      }

      if (
        current?.sentAt &&
        !current.summarySentAt &&
        local.weekday === 7 &&
        local.hour >= SUMMARY_FROM_HOUR
      ) {
        await this.sendSummary(
          current,
          settings.sprintWeekday,
          settings.sprintHour,
          settings.chatId,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Vector sprint tick failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  private async sendSummary(
    sprint: VectorSprint,
    weekday: number,
    hour: number,
    chatId: string | null,
  ): Promise<void> {
    const rows = await this.items.find({
      where: { sprintId: sprint.id },
      order: { position: 'ASC' },
    });
    const target = chatId ?? this.telegram.chatId();

    if (!target || rows.length === 0) return;

    const result = await this.telegram.request('sendMessage', {
      chat_id: target,
      text: summaryText(rows.map(viewOf), sprint.weekKey, { weekday, hour }),
      disable_web_page_preview: true,
    });

    if (result.ok) {
      sprint.summarySentAt = new Date();
      await this.sprints.save(sprint);
    }
  }

  // ---- buttons

  async buttonCallback(rest: string): Promise<string> {
    const match = /^(up|down|done):(\d{1,10})$/.exec(rest);

    if (!match) return 'Не понял кнопку';

    const row = await this.items.findOne({ where: { id: Number(match[2]) } });

    if (!row) return 'Этот пункт уже удалён из памяти';

    const short =
      row.title.length > 60 ? `${row.title.slice(0, 59)}…` : row.title;

    if (match[1] === 'done') {
      const undone = row.doneAt !== null;

      await this.items.update(
        { id: row.id },
        { doneAt: undone ? null : new Date() },
      );

      return undone
        ? `Отметка «сделано» снята: «${short}»`
        : `✅ Сделано: «${short}»`;
    }

    const vote = match[1] === 'up' ? 1 : -1;

    if (row.feedback === vote) {
      await this.items.update({ id: row.id }, { feedback: null });

      return `Отметка снята: «${short}»`;
    }

    await this.items.update({ id: row.id }, { feedback: vote });

    return vote > 0
      ? `👍 Учту: больше такого. «${short}»`
      : `👎 Учту: меньше такого. «${short}»`;
  }

  // ---- what the owner sees

  private async recentWeeks(): Promise<
    Array<{ week: string; items: ItemView[] }>
  > {
    const sprints = await this.sprints.find({
      order: { id: 'DESC' },
      take: STATS_WEEKS,
    });
    const out: Array<{ week: string; items: ItemView[] }> = [];

    for (const sprint of sprints) {
      const rows = await this.items.find({
        where: { sprintId: sprint.id },
        order: { position: 'ASC' },
      });

      out.push({ week: sprint.weekKey, items: rows.map(viewOf) });
    }

    return out;
  }

  async statusLines(): Promise<string[]> {
    const settings = await this.vector.settings();
    const weeks = await this.recentWeeks();
    const when = settings.sprintEnabled
      ? `${WEEKDAY_TITLES[settings.sprintWeekday]} в ${String(settings.sprintHour).padStart(2, '0')}:00, ${settings.sprintItems} пунктов`
      : 'выключены (/vector_sprint_plan on)';
    const last = weeks[0];

    return [
      `Спринты: ${when}${last ? `; последний ${last.week} — сделано ${last.items.filter((i) => i.doneAt).length} из ${last.items.length}` : '; ещё не было'}.`,
    ];
  }

  private async showCommand(): Promise<string> {
    const weeks = await this.recentWeeks();

    if (weeks.length === 0) {
      return 'Спринтов ещё не было. Первый придёт по расписанию (профиль и прогноз для него бот строит сам); сейчас: /vector_sprint_now.';
    }

    return [sprintText(weeks[0].items, weeks[0].week), '', statsText(weeks)]
      .join('\n')
      .slice(0, 3900);
  }

  private async nowCommand(): Promise<string> {
    if (this.running)
      return 'Подбор уже идёт — подождите, спринт придёт сюда же.';

    this.running = true;

    try {
      const outcome = await this.build();

      if (outcome.status === 'sent')
        return 'Спринт отправлен (он выше в чате). Итоги: /vector_sprint.';

      if (outcome.status === 'exists')
        return `${outcome.reason}. Показать: /vector_sprint`;

      return `Не получилось: ${outcome.reason}.`;
    } finally {
      this.running = false;
    }
  }

  // `/vector_sprint_plan` shows; `off` / `on` switch; `пн 9 4` = weekday, hour, items (any of them, in any order of the three kinds).
  private async planCommand(args: string): Promise<string> {
    const settings = await this.vector.settings();
    const words = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const describe = () =>
      settings.sprintEnabled
        ? `Спринт приходит в ${WEEKDAY_TITLES[settings.sprintWeekday]} в ${String(settings.sprintHour).padStart(2, '0')}:00 (${settings.timezone}), пунктов: ${settings.sprintItems}; итоги — в воскресенье вечером.`
        : 'Спринты выключены.';
    const help =
      'Изменить: /vector_sprint_plan пн 9 4 (день, час, число пунктов) · выключить: /vector_sprint_plan off · включить: on';

    if (words.length === 0) return `${describe()} ${help}`;

    if (words[0] === 'off' || words[0] === 'on') {
      settings.sprintEnabled = words[0] === 'on';
      await this.vector.saveSettings(settings);

      return describe();
    }

    const weekday = parseWeekday(words[0]);
    const hour = Number(words[1]);
    const count =
      words[2] === undefined ? settings.sprintItems : Number(words[2]);

    if (
      weekday === null ||
      !Number.isInteger(hour) ||
      hour < 0 ||
      hour > 21 ||
      !Number.isInteger(count) ||
      count < MIN_ITEMS ||
      count > MAX_ITEMS
    ) {
      return `Не понял. Нужно: день (пн…вс или 1…7), час 0–21 и число пунктов ${MIN_ITEMS}–${MAX_ITEMS}. ${help}`;
    }

    settings.sprintWeekday = weekday;
    settings.sprintHour = hour;
    settings.sprintItems = count;
    settings.sprintEnabled = true;
    await this.vector.saveSettings(settings);

    return describe();
  }
}

function viewOf(row: VectorSprintItem): ItemView {
  return {
    id: row.id,
    position: row.position,
    kind: row.kind,
    skillId: row.skillId,
    title: row.title,
    url: row.url,
    minutes: row.minutes,
    why: row.why,
    feedback: row.feedback,
    doneAt: row.doneAt,
  };
}
