import { IncomeTelegramService } from './income-telegram.service';

const idea = (over: Record<string, unknown> = {}) => ({
  id: 5,
  title: 'Корпуса',
  problem: 'p',
  audience: '',
  whyOwner: '',
  firstStep: '',
  validation: '',
  revenue: '',
  effortHours: null,
  iteration: 1,
  model: 'haiku',
  status: 'new',
  feedbackNote: null,
  ...over,
});

function setup(
  options: {
    chatId?: string | null;
    sendOk?: boolean;
    ideas?: Array<Record<string, unknown>>;
  } = {},
) {
  const stored: Array<Record<string, unknown>> = [];
  let nextMessage = 900;
  const settings: Record<string, unknown> = {
    enabled: true,
    hoursPerWeek: 10,
    weeklyLlmLimit: 300,
    ideasPerRun: 4,
    ideasWeekday: 1,
    digestHour: 10,
    models: ['haiku', 'deepseek'],
  };
  const income = {
    settings: jest.fn(async () => settings),
    updateSettings: jest.fn(async (patch: Record<string, unknown>) =>
      Object.assign(settings, patch),
    ),
    addNote: jest.fn(async (text: string) => ({ text })),
    notes: jest.fn(async () => [{ text: 'не предлагать 1С' }]),
  };
  const known = options.ideas ?? [idea()];
  const ideas = {
    onRun: jest.fn(),
    findOne: jest.fn(
      async (id: number) => known.find((i) => i.id === id) ?? null,
    ),
    feedback: jest.fn(async () => ({})),
    develop: jest.fn(async () => undefined),
    startManual: jest.fn(),
    list: jest.fn(async () => known),
    state: jest.fn(async () => ({
      running: false,
      lastAt: null,
      lastStatus: 'по кнопке: ответила haiku',
    })),
  };
  const llm = {
    budget: jest.fn(async () => ({ week: '2026-12-28', used: 3, limit: 300 })),
  };
  const telegram = {
    chatId: jest.fn(() =>
      options.chatId === undefined ? '42' : (options.chatId ?? undefined),
    ),
    api: jest.fn<
      Promise<{ message_id?: number } | null>,
      [string, Record<string, unknown>]
    >(async () =>
      options.sendOk === false ? null : { message_id: nextMessage++ },
    ),
    send: jest.fn(async () => true),
  };
  const messages = {
    create: jest.fn((x: Record<string, unknown>) => x),
    save: jest.fn(async (x: Record<string, unknown>) => {
      stored.push(x);

      return x;
    }),
    findOne: jest.fn(
      async ({ where }: { where: { messageId: number } }) =>
        stored.find((m) => m.messageId === where.messageId) ?? null,
    ),
  };
  const commands = { register: jest.fn() };
  const callbacks = { register: jest.fn() };
  const replies = { register: jest.fn() };
  const service = new IncomeTelegramService(
    income as never,
    ideas as never,
    llm as never,
    telegram as never,
    messages as never,
    commands as never,
    callbacks as never,
    replies as never,
  );

  return {
    service,
    income,
    ideas,
    telegram,
    stored,
    commands,
    callbacks,
    replies,
    settings,
  };
}

const ok = (ideas: unknown[]) => ({
  outcome: {
    ok: true as const,
    value: [],
    model: 'haiku',
    status: 'ответила haiku',
  },
  ideas,
  trigger: 'manual' as const,
  origin: 'page' as const,
});

describe('IncomeTelegramService', () => {
  it('registers its commands, its button prefix, its replies and listens to the runs', () => {
    const { service, commands, callbacks, replies, ideas } = setup();

    service.onModuleInit();

    expect(commands.register.mock.calls.map((c) => c[0])).toEqual([
      '/income',
      '/income_ideas',
      '/income_on',
      '/income_off',
      '/income_hours',
      '/income_budget',
      '/income_note',
    ]);
    expect(callbacks.register).toHaveBeenCalledWith(
      'inc',
      expect.any(Function),
    );
    expect(replies.register).toHaveBeenCalledWith(
      'income',
      expect.any(Function),
    );
    expect(ideas.onRun).toHaveBeenCalled();
  });

  it('after a run sends a summary and each idea with its buttons, remembering which message is which', async () => {
    const { service, telegram, stored } = setup();

    await service.publish(
      ok([idea(), idea({ id: 6, title: 'Вторая' })]) as never,
    );

    expect(telegram.api).toHaveBeenCalledTimes(3);
    expect(telegram.api.mock.calls[0][1].text).toContain('2 новых идей');
    expect(telegram.api.mock.calls[1][1]).toMatchObject({
      reply_markup: {
        inline_keyboard: [
          [{ callback_data: 'inc:l:5' }, { callback_data: 'inc:d:5' }],
          [{ callback_data: 'inc:v:5' }, { callback_data: 'inc:h:5' }],
        ],
      },
    });
    expect(stored).toEqual([
      { messageId: 900, kind: 'summary', ideaId: null },
      { messageId: 901, kind: 'idea', ideaId: 5 },
      { messageId: 902, kind: 'idea', ideaId: 6 },
    ]);
  });

  it('sends no ideas when Telegram did not take the summary (they stay on the page), and nothing without a chat', async () => {
    const down = setup({ sendOk: false });

    await down.service.publish(ok([idea()]) as never);
    expect(down.telegram.api).toHaveBeenCalledTimes(1);
    expect(down.stored).toEqual([]);

    const noChat = setup({ chatId: null });

    await noChat.service.publish(ok([idea()]) as never);
    expect(noChat.telegram.api).not.toHaveBeenCalled();
  });

  it('answers a failed run only when the owner started it from Telegram', async () => {
    const failed = (origin: string) => ({
      outcome: { ok: false, reason: 'models', status: 'модели не справились' },
      ideas: [],
      trigger: 'manual',
      origin,
    });
    const fromTelegram = setup();

    await fromTelegram.service.publish(failed('telegram') as never);
    expect(fromTelegram.telegram.send.mock.calls[0]).toEqual([
      expect.stringContaining('ЧТО СДЕЛАТЬ'),
    ]);

    for (const origin of ['page', 'schedule']) {
      const other = setup();

      await other.service.publish(failed(origin) as never);
      expect(other.telegram.send).not.toHaveBeenCalled();
    }
  });

  it('buttons: 👍, 👎 and hide mark the idea; «Развить» develops it with the owner’s comment, from Telegram', async () => {
    const { service, ideas } = setup({
      ideas: [idea({ feedbackNote: 'только B2B' })],
    });

    expect(await service.onButton('l:5')).toContain('👍 «Корпуса»');
    expect(ideas.feedback).toHaveBeenLastCalledWith(5, 'liked');
    expect(await service.onButton('d:5')).toContain('👎');
    expect(ideas.feedback).toHaveBeenLastCalledWith(5, 'disliked');
    expect(await service.onButton('h:5')).toContain('Скрыл');
    expect(await service.onButton('v:5')).toContain(
      'с вашим комментарием: «только B2B»',
    );
    expect(ideas.develop).toHaveBeenCalledWith(5, 'только B2B', 'telegram');
    expect(await service.onButton('l:99')).toBe('Этой идеи уже нет.');
    expect(await service.onButton('x:5')).toBe('Не понял кнопку.');
  });

  it('says when «Развить» cannot start now', async () => {
    const { service, ideas } = setup();

    ideas.develop.mockRejectedValueOnce(
      new Error('Модель уже занята идеями — подождите'),
    );

    expect(await service.onButton('v:5')).toBe(
      '⛔ Модель уже занята идеями — подождите',
    );
  });

  it('a Reply to an idea is a comment on it; to a summary — a rule; anything else is not ours', async () => {
    const { service, ideas, income, stored } = setup();

    stored.push(
      { messageId: 901, kind: 'idea', ideaId: 5 },
      { messageId: 900, kind: 'summary', ideaId: null },
    );

    expect(
      await service.onReply({ text: 'дорого', replyToMessageId: 901 }),
    ).toContain('Записал к «Корпуса»: «дорого»');
    expect(ideas.feedback).toHaveBeenCalledWith(5, 'new', 'дорого');

    expect(
      await service.onReply({ text: 'меньше курсов', replyToMessageId: 900 }),
    ).toContain('Добавил правило');
    expect(income.addNote).toHaveBeenCalledWith('меньше курсов', 'telegram');

    expect(
      await service.onReply({ text: 'просто текст', replyToMessageId: null }),
    ).toBeNull();
    expect(
      await service.onReply({ text: 'чужое', replyToMessageId: 1 }),
    ).toBeNull();
  });

  it('/income shows the state; /income_hours and /income_budget change it and explain a bad value', async () => {
    const { service, settings } = setup();

    const status = await service.statusText();

    expect(status).toContain('Доход: включён');
    expect(status).toContain('по 4 в понедельник с 10:00');
    expect(status).toContain('Запросов к моделям на этой неделе: 3 из 300');
    expect(status).toContain('последнее: «не предлагать 1С»');

    expect(await service.numberCommand('hoursPerWeek', '6', 1, 80)).toBe(
      'Часов в неделю: 6.',
    );
    expect(settings.hoursPerWeek).toBe(6);
    expect(
      await service.numberCommand('weeklyLlmLimit', 'много', 0, 10000),
    ).toContain('сейчас 300');
    expect(await service.numberCommand('hoursPerWeek', '0', 1, 80)).toContain(
      'целое от 1 до 80',
    );
  });

  it('/income_ideas starts a run from Telegram, or says why not; /income_note adds a rule; /income_on|off switch the schedule', async () => {
    const { service, ideas, income, settings } = setup();

    expect(await service.ideasCommand()).toContain('Придумываю');
    expect(ideas.startManual).toHaveBeenCalledWith('telegram');

    ideas.startManual.mockImplementationOnce(() => {
      throw new Error('Идеи уже придумываются — подождите');
    });
    expect(await service.ideasCommand()).toBe(
      '⛔ Идеи уже придумываются — подождите',
    );

    expect(await service.noteCommand('  ')).toContain('Напишите правило');
    expect(await service.noteCommand('без курсов')).toBe(
      'Добавил правило: «без курсов».',
    );
    expect(income.addNote).toHaveBeenCalledWith('без курсов', 'telegram');

    await service.enabledCommand(false);
    expect(settings.enabled).toBe(false);
  });
});
