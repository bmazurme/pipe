import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
  type TelegramReply,
  TelegramReplyRegistry,
} from '../loop/telegram-callbacks';
import { localMinutes } from '../telegram/quiet-hours';
import { TelegramService } from '../telegram/telegram.service';
import { VectorEvidence } from './entities/vector-evidence.entity';
import { VectorQuestion } from './entities/vector-question.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { evidenceFromAnswer, pickQuestion } from './interview-pick';
import { QUESTION_BANK } from './question-bank';
import { type Importance, importanceOf, reasonText } from './question-reason';
import { DIMENSION_TITLES, type Dimension, findSkill } from './taxonomy';
import { MAX_QUESTIONS_PER_DAY } from './vector-defaults';
import {
  INTERVIEW_SOURCE,
  VectorProfileService,
} from './vector-profile.service';
import { VectorForecastService } from './vector-forecast.service';
import { VectorService } from './vector.service';

const TICK_EVERY_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;
// A question nobody answered for this long is let go (counted as skipped), so one forgotten question does not stop the interview for good.
const EXPIRE_AFTER_MS = 48 * HOUR_MS;
// At least this long between two questions, so two a day do not arrive back to back.
const MIN_GAP_MS = 3 * HOUR_MS;

/** The local date (`YYYY-MM-DD`) of a moment in a time zone. */
export function localDay(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

// The interview of the owner in Telegram (VECTOR-PLAN.md, stage 2): a few questions a day about real cases — sales and industry processes first, since nothing
// in GitHub says anything about them — answered by a Reply or by the next message, turned into evidence for the profile. Questions go to the owner's own chat
// only: the answers are read from there. One question is open at a time; an unanswered one is let go after two days; a skipped one is never asked again.
// Pool: the profile is rebuilt by whatever model answers, or by counters; Telegram down = the question stays unsent and is tried at the next tick.
@Injectable()
export class VectorInterviewService implements OnModuleInit {
  private readonly logger = new Logger(VectorInterviewService.name);
  private asking = false;

  constructor(
    private readonly vector: VectorService,
    @InjectRepository(VectorQuestion)
    private readonly questions: Repository<VectorQuestion>,
    @InjectRepository(VectorEvidence)
    private readonly evidence: Repository<VectorEvidence>,
    @InjectRepository(VectorSkill)
    private readonly skills: Repository<VectorSkill>,
    private readonly profile: VectorProfileService,
    private readonly telegram: TelegramService,
    @Optional() private readonly replies?: TelegramReplyRegistry,
    @Optional() private readonly callbacks?: TelegramCallbackRegistry,
    @Optional() private readonly commands?: TelegramCommandRegistry,
    // The forecast says which skills are missing for the best directions; with none the order is by unknown-ness alone.
    @Optional() private readonly forecast?: VectorForecastService,
  ) {}

  onModuleInit(): void {
    this.vector.addStatusSection(() => this.statusLines());
    this.replies?.register('vector', (reply) => this.onReply(reply));
    this.callbacks?.register('vec', (rest) => this.onButton(rest));

    const reg = this.commands;

    if (!reg) return;

    reg.register('/vector_ask', () => this.askCommand());
    reg.register('/vector_skip', () => this.skipCommand());
    reg.register('/vector_interview', (args) => this.interviewCommand(args));
  }

  // ---- asking

  @Interval(TICK_EVERY_MS)
  @LeaderOnly()
  async tick(now = new Date()): Promise<void> {
    const settings = await this.vector.settings();

    if (!settings.enabled || settings.questionsPerDay <= 0) return;

    await this.expireOld(now);

    if (await this.openQuestion()) return;

    const hour = Math.floor(localMinutes(now, settings.timezone) / 60);

    if (hour < settings.questionFromHour || hour >= settings.questionToHour)
      return;

    if (
      (await this.askedToday(now, settings.timezone)) >=
      settings.questionsPerDay
    )
      return;

    const last = await this.questions.findOne({
      where: {},
      order: { id: 'DESC' },
    });

    if (last && now.getTime() - last.askedAt.getTime() < MIN_GAP_MS) return;

    await this.ask(now);
  }

  /** Sends the next question. Returns what to tell the owner when it was asked by hand, null when it went out. */
  async ask(now = new Date()): Promise<string | null> {
    if (this.asking) return 'Вопрос уже отправляется — подождите минуту.';

    this.asking = true;

    try {
      const chatId = this.telegram.chatId();

      if (!chatId) return 'Не задан чат владельца (TELEGRAM_CHAT_ID).';

      const all = await this.questions.find();
      const profile = await this.skills.find();
      const last = all.reduce<VectorQuestion | null>(
        (latest, row) => (!latest || row.id > latest.id ? row : latest),
        null,
      );
      const needed = await this.neededSkills();
      const template = pickQuestion({
        asked: new Set(all.map((row) => row.templateId)),
        confidence: new Map(
          profile.map((row) => [row.skillId, row.confidence]),
        ),
        lastDimension: (last?.dimension as Dimension | undefined) ?? undefined,
        importance: new Map(
          [...needed].map(([skillId, entry]) => [skillId, entry.weight]),
        ),
      });

      if (!template)
        return 'Все вопросы банка уже заданы. Новые появятся с обновлением модуля.';

      const skill = findSkill(template.skillId)!;
      const row = await this.questions.save(
        this.questions.create({
          templateId: template.id,
          skillId: template.skillId,
          dimension: skill.dimension,
          text: template.text,
          status: 'asked',
          askedAt: now,
          answeredAt: null,
          telegramMessageId: null,
          answer: null,
        }),
      );
      const sent = await this.telegram.api<{ message_id?: number }>(
        'sendMessage',
        {
          chat_id: chatId,
          text: [
            `Вопрос №${row.id} · ${DIMENSION_TITLES[skill.dimension]} · ${skill.name}`,
            '',
            template.text,
            '',
            ...(reasonText(template.skillId, needed.get(template.skillId))
              ? [
                  reasonText(template.skillId, needed.get(template.skillId))!,
                  '',
                ]
              : []),
            'Ответьте сообщением (лучше «Ответить» на это). Пока вопрос открыт, ваш следующий текст считается ответом. Про что-то другое — после ответа или /vector_skip.',
          ].join('\n'),
          disable_web_page_preview: true,
          reply_markup: {
            inline_keyboard: [
              [{ text: 'Пропустить', callback_data: `vec:skip:${row.id}` }],
            ],
          },
        },
      );

      if (!sent) {
        // Nothing reached the owner: the question is not «asked». It is taken back and tried at the next tick.
        await this.questions.delete({ id: row.id });

        return 'Telegram не принял сообщение — попробую позже.';
      }

      row.telegramMessageId = sent.message_id ?? null;
      await this.questions.save(row);

      return null;
    } finally {
      this.asking = false;
    }
  }

  // The skills the best directions need and the profile has no data on. A forecast that cannot be read only means the order is by unknown-ness alone.
  private async neededSkills(): Promise<Map<string, Importance>> {
    try {
      return importanceOf((await this.forecast?.latest())?.lines ?? []);
    } catch {
      return new Map();
    }
  }

  private async openQuestion(): Promise<VectorQuestion | null> {
    return this.questions.findOne({
      where: { status: 'asked' },
      order: { id: 'DESC' },
    });
  }

  private async expireOld(now: Date): Promise<void> {
    const open = await this.openQuestion();

    if (open && now.getTime() - open.askedAt.getTime() > EXPIRE_AFTER_MS) {
      open.status = 'skipped';
      await this.questions.save(open);
    }
  }

  private async askedToday(now: Date, timeZone: string): Promise<number> {
    const recent = await this.questions.find({
      where: {
        askedAt: MoreThanOrEqual(new Date(now.getTime() - 36 * HOUR_MS)),
      },
    });
    const today = localDay(now, timeZone);

    return recent.filter((row) => localDay(row.askedAt, timeZone) === today)
      .length;
  }

  // ---- answering

  /** The owner's free text: the answer to the open question, unless it is a Reply to some other message. Null = not mine (nothing is waiting). */
  async onReply(reply: TelegramReply): Promise<string | null> {
    const open = await this.openQuestion();

    if (!open) return null;

    if (
      reply.replyToMessageId !== null &&
      open.telegramMessageId !== null &&
      reply.replyToMessageId !== open.telegramMessageId
    ) {
      return null;
    }

    const now = new Date();
    const item = evidenceFromAnswer(open, reply.text, now);

    // An answer to the same question again (it cannot be: one answer closes the question) is not stored twice.
    await this.evidence.delete({
      sourceKey: INTERVIEW_SOURCE,
      ref: item.ref,
      skillId: item.skillId,
    });
    await this.evidence.insert({ ...item, sourceKey: INTERVIEW_SOURCE });
    open.answer = reply.text;
    open.answeredAt = now;
    open.status = 'answered';
    await this.questions.save(open);
    this.profile.rebuildSoon();

    const settings = await this.vector.settings();
    const skill = findSkill(open.skillId);

    return `Записал — «${skill?.name ?? open.skillId}». Профиль обновится в течение нескольких минут: /vector_profile. Следующий вопрос придёт позже (до ${settings.questionsPerDay} в день, с ${settings.questionFromHour} до ${settings.questionToHour}); сразу ещё один: /vector_ask.`;
  }

  private async skip(open: VectorQuestion): Promise<string> {
    open.status = 'skipped';
    await this.questions.save(open);

    return 'Пропустил, этот вопрос больше не задам. Следующий — по расписанию или /vector_ask.';
  }

  private async onButton(rest: string): Promise<string> {
    const [action, id] = rest.split(':');
    const open = await this.openQuestion();

    if (action === 'skip' && open && String(open.id) === id)
      return this.skip(open);

    return 'Этот вопрос уже закрыт.';
  }

  // ---- commands

  private async askCommand(): Promise<string> {
    const settings = await this.vector.settings();

    if (!settings.enabled) return 'Vector выключен: /vector_on';

    const open = await this.openQuestion();

    if (open) {
      return `Вопрос №${open.id} ждёт ответа:\n\n${open.text}\n\nОтветьте сообщением или /vector_skip.`;
    }

    return (await this.ask()) ?? 'Отправил вопрос.';
  }

  private async skipCommand(): Promise<string> {
    const open = await this.openQuestion();

    return open ? this.skip(open) : 'Открытого вопроса нет.';
  }

  private async interviewCommand(args: string): Promise<string> {
    const settings = await this.vector.settings();
    const arg = args.trim().toLowerCase();

    if (!arg) {
      return [
        `Вопросов в день: ${settings.questionsPerDay === 0 ? 'выключено' : settings.questionsPerDay}; часы: ${settings.questionFromHour}–${settings.questionToHour} (${settings.timezone}).`,
        'Изменить: /vector_interview 3 — вопросов в день (0 — выключить), /vector_interview 10-20 — часы.',
      ].join('\n');
    }

    const perDay = /^\d+$/.exec(arg);
    const hours = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(arg);

    if (perDay) {
      const value = Number(perDay[0]);

      if (value > MAX_QUESTIONS_PER_DAY)
        return `Не больше ${MAX_QUESTIONS_PER_DAY} в день.`;

      settings.questionsPerDay = value;
      await this.vector.saveSettings(settings);

      return value === 0
        ? 'Интервью выключено (вручную: /vector_ask).'
        : `Теперь вопросов в день: до ${value}.`;
    }

    if (hours) {
      const from = Number(hours[1]);
      const to = Number(hours[2]);

      if (from > 23 || to > 24 || from >= to)
        return 'Часы вида 10-20: начало меньше конца, от 0 до 24.';

      settings.questionFromHour = from;
      settings.questionToHour = to;
      await this.vector.saveSettings(settings);

      return `Вопросы приходят с ${from} до ${to} (${settings.timezone}).`;
    }

    return 'Не понял. /vector_interview 3 — вопросов в день, /vector_interview 10-20 — часы.';
  }

  async statusLines(): Promise<string[]> {
    const settings = await this.vector.settings();
    const all = await this.questions.find();
    const answered = all.filter((row) => row.status === 'answered').length;
    const skipped = all.filter((row) => row.status === 'skipped').length;
    const open = all.find((row) => row.status === 'asked');
    const today = await this.askedToday(new Date(), settings.timezone);

    return [
      `Интервью: ${settings.questionsPerDay === 0 ? 'выключено' : `до ${settings.questionsPerDay} в день, ${settings.questionFromHour}–${settings.questionToHour}`}; отвечено ${answered}, пропущено ${skipped} из ${QUESTION_BANK.length}; сегодня задано ${today}${open ? `; ждёт ответа вопрос №${open.id}` : ''}.`,
    ];
  }
}
