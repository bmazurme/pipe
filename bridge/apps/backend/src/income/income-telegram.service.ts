import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
  type TelegramReply,
  TelegramReplyRegistry,
} from '../loop/telegram-callbacks';
import { TelegramService } from '../telegram/telegram.service';
import type { IdeaStatus } from './entities/income-idea.entity';
import { IncomeTelegramMessage } from './entities/income-telegram-message.entity';
import { MAX_HOURS_PER_WEEK, MAX_WEEKLY_LLM_LIMIT } from './income-defaults';
import { IncomeIdeasService, type RunReport } from './income-ideas.service';
import { IncomeLlmService } from './income-llm.service';
import { IncomeService } from './income.service';
import {
  failureText,
  ideaButtons,
  ideaText,
  summaryText,
} from './telegram-text';

const MARKS: Record<
  string,
  { status: IdeaStatus; answer: (title: string) => string }
> = {
  l: {
    status: 'liked',
    answer: (t) =>
      `👍 «${t}» — учту. Почему понравилась — ответьте на сообщение идеи.`,
  },
  d: {
    status: 'disliked',
    answer: (t) =>
      `👎 «${t}» — таких больше не предложу. Почему — ответьте на сообщение идеи, это поможет точнее.`,
  },
  h: {
    status: 'hidden',
    answer: (t) =>
      `Скрыл «${t}». Вернуть — на странице Доход → Идеи → скрытые.`,
  },
};

// The Income module in the owner's Telegram (INCOME-PLAN.md, stage 4). It registers with loop's registries (commands, buttons, replies — loop cannot
// import satellites) and listens to the ideas' runs; the ideas know nothing about Telegram.
//  - after a run: a summary and one message per idea with 👍 / 👎 / «Развить» / «Скрыть»;
//  - a Reply to an idea is a comment on it (it goes into the next question); a Reply to a summary is a new rule for the module (its context);
//  - commands: /income (status), /income_ideas, /income_on|off, /income_hours N, /income_budget N, /income_note <text>.
// Pool: Telegram itself is the core's single bot; when it does not take a message the ideas are still on the page, and the run says so in the log.
@Injectable()
export class IncomeTelegramService implements OnModuleInit {
  private readonly logger = new Logger(IncomeTelegramService.name);

  constructor(
    private readonly income: IncomeService,
    private readonly ideas: IncomeIdeasService,
    private readonly llm: IncomeLlmService,
    private readonly telegram: TelegramService,
    @InjectRepository(IncomeTelegramMessage)
    private readonly messages: Repository<IncomeTelegramMessage>,
    @Optional() private readonly commands?: TelegramCommandRegistry,
    @Optional() private readonly callbacks?: TelegramCallbackRegistry,
    @Optional() private readonly replies?: TelegramReplyRegistry,
  ) {}

  onModuleInit(): void {
    this.ideas.onRun((report) => this.publish(report));
    this.callbacks?.register('inc', (rest) => this.onButton(rest));
    this.replies?.register('income', (reply) => this.onReply(reply));

    const reg = this.commands;

    if (!reg) return;

    reg.register('/income', () => this.statusText());
    reg.register('/income_ideas', () => this.ideasCommand());
    reg.register('/income_on', () => this.enabledCommand(true));
    reg.register('/income_off', () => this.enabledCommand(false));
    reg.register('/income_hours', (args) =>
      this.numberCommand('hoursPerWeek', args, 1, MAX_HOURS_PER_WEEK),
    );
    reg.register('/income_budget', (args) =>
      this.numberCommand('weeklyLlmLimit', args, 0, MAX_WEEKLY_LLM_LIMIT),
    );
    reg.register('/income_note', (args) => this.noteCommand(args));
  }

  // ---- after a run

  async publish(report: RunReport): Promise<void> {
    const { outcome } = report;

    if (!outcome.ok) {
      // The weekly run's failure is told by the ideas service itself (through the notifier, quiet hours respected); a run from the page shows its
      // reason there. Only a run the owner started from Telegram is answered here.
      if (report.origin === 'telegram') {
        await this.telegram.send(
          failureText(
            report.trigger === 'develop'
              ? 'новая версия идеи не получена'
              : 'идеи не получены',
            outcome,
          ),
        );
      }

      return;
    }

    if (report.ideas.length === 0) return;

    const summary = await this.sendTracked(
      summaryText(report.ideas.length, outcome.model, report.trigger),
      undefined,
      { kind: 'summary', ideaId: null },
    );

    if (!summary) {
      this.logger.warn(
        'Income: Telegram did not take the summary of ideas — they are on the page',
      );

      return;
    }

    for (const idea of report.ideas) {
      await this.sendTracked(ideaText(idea), ideaButtons(idea.id), {
        kind: 'idea',
        ideaId: idea.id,
      });
    }
  }

  private async sendTracked(
    text: string,
    buttons: Array<Array<{ text: string; callback_data: string }>> | undefined,
    meta: Pick<IncomeTelegramMessage, 'kind' | 'ideaId'>,
  ): Promise<number | null> {
    const chatId = this.telegram.chatId();

    if (!chatId) return null;

    const sent = await this.telegram.api<{ message_id?: number }>(
      'sendMessage',
      {
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
      },
    );

    if (!sent?.message_id) return null;

    await this.messages.save(
      this.messages.create({ messageId: sent.message_id, ...meta }),
    );

    return sent.message_id;
  }

  // ---- buttons

  async onButton(rest: string): Promise<string> {
    const [action, raw] = rest.split(':');
    const id = Number(raw);
    const idea = Number.isInteger(id) ? await this.ideas.findOne(id) : null;

    if (!idea) return 'Этой идеи уже нет.';

    if (action === 'v') {
      try {
        await this.ideas.develop(id, idea.feedbackNote, 'telegram');
      } catch (error) {
        return `⛔ ${error instanceof Error ? error.message : String(error)}`;
      }

      return `Развиваю «${idea.title}»${idea.feedbackNote ? ` с вашим комментарием: «${idea.feedbackNote}»` : ''} — пришлю новую версию, когда модель ответит.`;
    }

    const mark = MARKS[action];

    if (!mark) return 'Не понял кнопку.';

    await this.ideas.feedback(id, mark.status);

    return mark.answer(idea.title);
  }

  // ---- replies

  /** A Reply to one of the module's messages; anything else is not ours (null). */
  async onReply(reply: TelegramReply): Promise<string | null> {
    if (reply.replyToMessageId === null) return null;

    const message = await this.messages.findOne({
      where: { messageId: reply.replyToMessageId },
    });

    if (!message) return null;

    if (message.kind === 'idea' && message.ideaId !== null) {
      const idea = await this.ideas.findOne(message.ideaId);

      if (!idea) return 'Этой идеи уже нет.';

      await this.ideas.feedback(idea.id, idea.status, reply.text);

      return `Записал к «${idea.title}»: «${reply.text}». Учту в следующих идеях; «Развить» под идеей возьмёт этот комментарий.`;
    }

    await this.income.addNote(reply.text, 'telegram');

    return `Добавил правило: «${reply.text}». Все правила — /income или Доход → Контекст.`;
  }

  // ---- commands

  async statusText(): Promise<string> {
    const [settings, budget, notes, ideas, state] = await Promise.all([
      this.income.settings(),
      this.llm.budget(),
      this.income.notes(),
      this.ideas.list(),
      this.ideas.state(),
    ]);
    const count = (status: IdeaStatus) =>
      ideas.filter((idea) => idea.status === status).length;
    const weekday = [
      'понедельник',
      'вторник',
      'среду',
      'четверг',
      'пятницу',
      'субботу',
      'воскресенье',
    ][settings.ideasWeekday - 1];

    return [
      `Доход: ${settings.enabled ? 'включён' : 'выключен (/income_on)'}`,
      `Идеи: по ${settings.ideasPerRun} в ${weekday} с ${settings.digestHour}:00; ${state.running ? 'модель сейчас работает' : `последний запуск: ${state.lastStatus ?? 'ещё не было'}`}`,
      `Идей: новых ${count('new')}, 👍 ${count('liked')}, 👎 ${count('disliked')}, скрыто ${count('hidden')}`,
      `Время на новое: ${settings.hoursPerWeek} ч в неделю`,
      `Запросов к моделям на этой неделе: ${budget.used} из ${budget.limit}`,
      `Модели по порядку: ${settings.models.join(', ') || 'нет'}`,
      `Правил: ${notes.length}${notes.length ? ` (последнее: «${notes[0].text}»)` : ''}`,
      '',
      'Команды: /income_ideas — придумать сейчас; /income_hours N; /income_budget N; /income_note <текст> — новое правило; /income_on, /income_off.',
    ].join('\n');
  }

  async ideasCommand(): Promise<string> {
    try {
      this.ideas.startManual('telegram');
    } catch (error) {
      return `⛔ ${error instanceof Error ? error.message : String(error)}`;
    }

    return 'Придумываю идеи — пришлю, когда модель ответит (может занять несколько минут).';
  }

  async enabledCommand(enabled: boolean): Promise<string> {
    await this.income.updateSettings({ enabled });

    return enabled
      ? 'Доход включён: идеи по расписанию снова будут приходить.'
      : 'Доход выключен: по расписанию ничего не запускается. Страница и /income_ideas работают.';
  }

  async numberCommand(
    field: 'hoursPerWeek' | 'weeklyLlmLimit',
    args: string,
    min: number,
    max: number,
  ): Promise<string> {
    const value = Number(args.trim());
    const title =
      field === 'hoursPerWeek'
        ? 'Часов в неделю'
        : 'Запросов к моделям в неделю';

    if (!/^\d+$/.test(args.trim()) || value < min || value > max) {
      const settings = await this.income.settings();

      return `${title}: сейчас ${settings[field]}. Чтобы изменить — целое от ${min} до ${max}, например ${field === 'hoursPerWeek' ? '/income_hours 6' : '/income_budget 200'}.`;
    }

    await this.income.updateSettings({ [field]: value });

    return `${title}: ${value}.`;
  }

  async noteCommand(args: string): Promise<string> {
    const text = args.trim();

    if (!text)
      return 'Напишите правило после команды: /income_note не предлагать курсы. Или ответьте на сводку идей.';

    await this.income.addNote(text, 'telegram');

    return `Добавил правило: «${text}».`;
  }
}
