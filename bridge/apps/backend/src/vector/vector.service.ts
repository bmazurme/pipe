import { Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { TelegramCommandRegistry } from '../loop/telegram-callbacks';
import { TelegramChatsService } from '../telegram/telegram-chats.service';
import { TelegramService } from '../telegram/telegram.service';
import { VectorSettings } from './entities/vector-settings.entity';
import {
  DEFAULT_GITHUB_LOGINS,
  DEFAULT_QUESTION_FROM_HOUR,
  DEFAULT_QUESTION_TO_HOUR,
  DEFAULT_QUESTIONS_PER_DAY,
  DEFAULT_MODELS,
  DEFAULT_TIMEZONE,
  MODEL_CHOICES,
  VECTOR_SETTINGS_ID,
} from './vector-defaults';
import {
  DIMENSIONS,
  DIMENSION_TITLES,
  SKILLS,
  TAXONOMY_VERSION,
  skillsOf,
} from './taxonomy';

// A chat id for /vector_chat: a numeric id (groups are negative) or a public @username.
const CHAT_ID_RE = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/;

// Vector: the owner's profile of skills, the directions for the next 1, 2 and 3 years, and short reading sprints (VECTOR-PLAN.md). Stage 0 is the
// ground the rest stands on: the settings, the list of skills, the Telegram commands, and (in loop/) the way a free-text answer of the owner reaches
// a module. The page's HTTP endpoints are in vector.controller.ts. Pool: the models are an ordered list, not one name.
@Injectable()
export class VectorService implements OnModuleInit {
  constructor(
    @InjectRepository(VectorSettings)
    private readonly settingsRepo: Repository<VectorSettings>,
    private readonly telegram: TelegramService,
    @Optional() private readonly chats?: TelegramChatsService,
    @Optional() private readonly commands?: TelegramCommandRegistry,
  ) {}

  // Other parts of the module add their own lines to /vector (the profile's sources and how the last read went).
  private readonly statusSections: Array<() => Promise<string[]>> = [];

  addStatusSection(section: () => Promise<string[]>): void {
    this.statusSections.push(section);
  }

  async saveSettings(settings: VectorSettings): Promise<VectorSettings> {
    return this.settingsRepo.save(settings);
  }

  onModuleInit(): void {
    const reg = this.commands;

    if (!reg) return;

    reg.register('/vector', () => this.statusText());
    reg.register('/vector_chat', (args) => this.chatCommand(args));
    reg.register('/vector_on', () => this.enabledCommand(true));
    reg.register('/vector_off', () => this.enabledCommand(false));
    reg.register('/vector_models', (args) => this.modelsCommand(args));
  }

  async settings(): Promise<VectorSettings> {
    const known = await this.settingsRepo.findOne({
      where: { id: VECTOR_SETTINGS_ID },
    });

    if (known) return known;

    return this.settingsRepo.save(
      this.settingsRepo.create({
        id: VECTOR_SETTINGS_ID,
        enabled: true,
        chatId: null,
        chatTitle: null,
        models: DEFAULT_MODELS,
        githubLogins: DEFAULT_GITHUB_LOGINS,
        newReposPrivate: true,
        questionsPerDay: DEFAULT_QUESTIONS_PER_DAY,
        questionFromHour: DEFAULT_QUESTION_FROM_HOUR,
        questionToHour: DEFAULT_QUESTION_TO_HOUR,
        answersToModel: false,
        llmEnabled: true,
        lastSyncAt: null,
        lastSignalsAt: null,
        lastForecastAt: null,
        sprintEnabled: true,
        sprintWeekday: 1,
        sprintHour: 9,
        sprintItems: 4,
        interests: [],
        interestsAskedAt: null,
        lastBacktestQuarter: null,
        timezone: DEFAULT_TIMEZONE,
      }),
    );
  }

  async statusText(): Promise<string> {
    const settings = await this.settings();
    const perDimension = DIMENSIONS.map(
      (dimension) =>
        `• ${DIMENSION_TITLES[dimension]}: ${skillsOf(dimension).length}`,
    );

    const extra: string[] = [];

    for (const section of this.statusSections) {
      try {
        extra.push(...(await section()));
      } catch (error) {
        extra.push(
          `⚠️ ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return [
      `Vector: ${settings.enabled ? 'включён' : 'выключен'}.`,
      `Навыки (список v${TAXONOMY_VERSION}, всего ${SKILLS.length}):`,
      ...perDimension,
      `Модели профиля: ${settings.models.join(' → ') || 'не заданы (только счётчики)'}.`,
      settings.chatId
        ? `Чат для подборок: ${settings.chatTitle ?? settings.chatId}.`
        : 'Чат для подборок: этот (отдельный не привязан).',
      ...extra,
      'Профиль: /vector_profile · /vector_github · /vector_sync · /vector_llm · вопросы: /vector_ask · направления: /vector_directions · /vector_forecast · спринт: /vector_sprint · /vector_sprint_plan · сверка прогнозов: /vector_backtest.',
      'Остальное: /vector_chat · /vector_models · /vector_on · /vector_off',
    ].join('\n');
  }

  private async enabledCommand(on: boolean): Promise<string> {
    const settings = await this.settings();

    settings.enabled = on;
    await this.settingsRepo.save(settings);

    return on ? 'Vector включён.' : 'Vector выключен. /vector_on — включить.';
  }

  // The pool of models, in the order they are tried: `/vector_models haiku deepseek`; no arguments shows it.
  private async modelsCommand(args: string): Promise<string> {
    const settings = await this.settings();
    const wanted = args
      .split(/[\s,→>]+/)
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean);

    if (wanted.length === 0) {
      return `Модели профиля по порядку: ${settings.models.join(' → ') || 'не заданы'}.\nМожно: ${MODEL_CHOICES.join(', ')}. Задать: /vector_models haiku deepseek`;
    }

    const unknown = wanted.filter((name) => !MODEL_CHOICES.includes(name));

    if (unknown.length > 0) {
      return `Не знаю модель: ${unknown.join(', ')}. Можно: ${MODEL_CHOICES.join(', ')}.`;
    }

    settings.models = [...new Set(wanted)];
    await this.settingsRepo.save(settings);

    return `Готово: ${settings.models.join(' → ')}.${settings.models.length < 2 ? '\n⚠️ Одна модель — единая точка отказа; добавьте вторую.' : ''}`;
  }

  private async chatCommand(args: string): Promise<string> {
    const settings = await this.settings();
    const arg = args.trim();

    if (arg === 'off') {
      settings.chatId = null;
      settings.chatTitle = null;
      await this.settingsRepo.save(settings);

      return 'Отдельный чат отвязан: подборки будут приходить в этот чат.';
    }

    if (arg) {
      if (!CHAT_ID_RE.test(arg)) {
        return `«${arg.slice(0, 40)}» не похоже на id чата. Нужно число (у групп — с минусом) или @имя канала.`;
      }

      const known = (await this.chats?.list())?.find(
        (chat) => chat.chatId === arg,
      );
      const probe = await this.telegram.request('sendMessage', {
        chat_id: arg,
        text: '✅ Сюда будут приходить подборки Vector.',
        disable_web_page_preview: true,
      });

      if (!probe.ok) {
        return `Не получилось написать в чат ${arg}: ${probe.reason}. Бот должен быть в этом чате (в канале — администратором).`;
      }

      settings.chatId = arg;
      settings.chatTitle = known?.title ?? null;
      await this.settingsRepo.save(settings);

      return `Готово: подборки будут приходить в «${known?.title ?? arg}». Вопросы по профилю по-прежнему приходят сюда, в личный чат: ответы читаются только отсюда.`;
    }

    const seen = ((await this.chats?.list()) ?? []).filter(
      (chat) =>
        chat.botStatus === 'member' ||
        chat.botStatus === 'administrator' ||
        chat.botStatus === 'creator',
    );
    const lines = [
      settings.chatId
        ? `Сейчас: ${settings.chatTitle ?? settings.chatId} (${settings.chatId}). /vector_chat off — отвязать.`
        : 'Отдельный чат не привязан.',
    ];

    if (seen.length > 0) {
      lines.push(
        'Где бот состоит:',
        ...seen.map(
          (chat) =>
            `• ${chat.title ?? chat.type} — /vector_chat ${chat.chatId}`,
        ),
      );
    } else {
      lines.push(
        'Бот пока не видел ни одной группы или канала. Добавьте его в группу (в канал — администратором) и повторите /vector_chat; или пришлите id: /vector_chat -100…',
      );
    }

    return lines.join('\n');
  }
}
