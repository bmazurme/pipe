import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
  TelegramReplyRegistry,
} from '../loop/telegram-callbacks';
import { QUESTION_BANK } from './question-bank';
import { VectorInterviewService, localDay } from './vector-interview.service';

// 12:00 in Moscow.
const NOON = new Date('2026-12-18T09:00:00Z');
const hoursAfter = (date: Date, hours: number) =>
  new Date(date.getTime() + hours * 3_600_000);

interface Row {
  id: number;
  templateId: string;
  skillId: string;
  dimension: string;
  text: string;
  status: string;
  askedAt: Date;
  answeredAt: Date | null;
  telegramMessageId: number | null;
  answer: string | null;
}

function build(
  over: {
    sendOk?: boolean;
    chatId?: string | undefined;
    forecast?: unknown;
  } = {},
) {
  const settings = {
    enabled: true,
    timezone: 'Europe/Moscow',
    questionsPerDay: 2,
    questionFromHour: 10,
    questionToHour: 20,
  };
  const db = {
    rows: [] as Row[],
    evidence: [] as Array<Record<string, unknown>>,
  };
  let nextId = 1;
  const questions = {
    find: jest.fn(
      async (options?: { where?: { askedAt?: { _value: Date } } }) => {
        const since = options?.where?.askedAt?._value;

        return since
          ? db.rows.filter((row) => row.askedAt >= since)
          : [...db.rows];
      },
    ),
    findOne: jest.fn(async (options: { where: { status?: string } }) => {
      const list = options.where.status
        ? db.rows.filter((row) => row.status === options.where.status)
        : db.rows;

      return list.reduce<Row | null>(
        (best, row) => (!best || row.id > best.id ? row : best),
        null,
      );
    }),
    create: jest.fn((value: Omit<Row, 'id'>) => ({ ...value }) as Row),
    save: jest.fn(async (row: Row) => {
      if (!row.id) {
        row.id = nextId++;
        db.rows.push(row);
      }

      return row;
    }),
    delete: jest.fn(async ({ id }: { id: number }) => {
      db.rows = db.rows.filter((row) => row.id !== id);
    }),
  };
  const evidence = {
    delete: jest.fn(async (where: { ref: string }) => {
      db.evidence = db.evidence.filter((row) => row.ref !== where.ref);
    }),
    insert: jest.fn(async (row: Record<string, unknown>) => {
      db.evidence.push(row);
    }),
  };
  const skills = {
    find: jest.fn(
      async () => [] as Array<{ skillId: string; confidence: number }>,
    ),
  };
  const profile = { rebuildSoon: jest.fn() };
  const sent: Array<Record<string, unknown>> = [];
  const telegram = {
    chatId: () => ('chatId' in over ? over.chatId : '42'),
    api: jest.fn(async (_method: string, body: Record<string, unknown>) => {
      sent.push(body);

      return over.sendOk === false ? null : { message_id: 500 + sent.length };
    }),
  };
  const vector = {
    settings: jest.fn(async () => settings),
    saveSettings: jest.fn(async () => settings),
    addStatusSection: jest.fn(),
  };
  const replies = new TelegramReplyRegistry();
  const callbacks = new TelegramCallbackRegistry();
  const commands = new TelegramCommandRegistry();
  const service = new VectorInterviewService(
    vector as never,
    questions as never,
    evidence as never,
    skills as never,
    profile as never,
    telegram as never,
    replies,
    callbacks,
    commands,
    over.forecast as never,
  );

  service.onModuleInit();

  return {
    service,
    settings,
    db,
    profile,
    sent,
    telegram,
    replies,
    callbacks,
    commands,
    skills,
  };
}

describe('VectorInterviewService.tick', () => {
  it('asks one question to the owner’s chat, with a skip button, and remembers the message', async () => {
    const { service, db, sent } = build();

    await service.tick(NOON);

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({
      status: 'asked',
      telegramMessageId: 501,
    });
    expect(sent[0]).toMatchObject({ chat_id: '42' });
    expect(String(sent[0].text)).toContain(`Вопрос №${db.rows[0].id}`);
    expect(String(sent[0].text)).toContain(db.rows[0].text);
    expect(JSON.stringify(sent[0].reply_markup)).toContain(
      `vec:skip:${db.rows[0].id}`,
    );
  });

  it('asks first about what the best directions need and explains why, so the missing information is asked for by the bot itself', async () => {
    const forecast = {
      latest: jest.fn(async () => ({
        runAt: new Date(),
        lines: [
          {
            horizon: 1,
            rank: 1,
            directionName: 'Presale / solution-инженер',
            unknown: ['sales.negotiation'],
          },
        ],
      })),
    };
    const { service, sent } = build({ forecast });

    await service.tick(NOON);

    const text = String(sent[0].text);

    expect(text).toContain('Переговоры и возражения');
    expect(text).toContain('Зачем спрашиваю');
    expect(text).toContain('«Presale / solution-инженер»');
  });

  it('asks anyway, by unknown-ness, when the forecast cannot be read', async () => {
    const { service, sent } = build({
      forecast: {
        latest: async () => {
          throw new Error('db down');
        },
      },
    });

    await service.tick(NOON);

    expect(sent).toHaveLength(1);
    expect(String(sent[0].text)).not.toContain('Зачем спрашиваю');
  });

  it('keeps to the daily limit, the hours, the gap between questions, and one open question at a time', async () => {
    const { service, db, settings } = build();

    await service.tick(NOON);
    await service.tick(hoursAfter(NOON, 1));
    expect(db.rows).toHaveLength(1); // one is still open

    db.rows[0].status = 'answered';
    await service.tick(hoursAfter(NOON, 1));
    expect(db.rows).toHaveLength(1); // less than 3 hours since the last

    await service.tick(hoursAfter(NOON, 4));
    expect(db.rows).toHaveLength(2);

    db.rows[1].status = 'answered';
    await service.tick(hoursAfter(NOON, 8));
    expect(db.rows).toHaveLength(2); // two today already

    settings.questionsPerDay = 5;
    await service.tick(new Date('2026-12-18T22:30:00Z')); // 01:30 MSK of the next day
    expect(db.rows).toHaveLength(2); // outside the hours
  });

  it('does nothing when switched off or at zero a day', async () => {
    const { service, db, settings } = build();

    settings.enabled = false;
    await service.tick(NOON);
    settings.enabled = true;
    settings.questionsPerDay = 0;
    await service.tick(NOON);

    expect(db.rows).toHaveLength(0);
  });

  it('lets an open question go after two days, so the interview does not stand still', async () => {
    const { service, db } = build();

    await service.tick(NOON);
    await service.tick(hoursAfter(NOON, 49));

    expect(db.rows[0].status).toBe('skipped');
    expect(db.rows).toHaveLength(2);
  });

  it('takes the question back when Telegram does not accept it, and tries again at the next tick', async () => {
    const { service, db, telegram } = build({ sendOk: false });

    await service.tick(NOON);

    expect(db.rows).toHaveLength(0);
    expect(telegram.api).toHaveBeenCalledTimes(1);
    expect(await service.ask(NOON)).toContain('попробую позже');
  });

  it('asks about the least known dimension first and not the same one twice in a row', async () => {
    const { service, db } = build();

    await service.ask(NOON);
    db.rows[0].status = 'answered';
    await service.ask(hoursAfter(NOON, 4));

    expect(db.rows[0].dimension).not.toBe(db.rows[1].dimension);
  });

  it('says when the bank is used up and when there is no chat', async () => {
    const { service, db } = build();

    for (const template of QUESTION_BANK) {
      db.rows.push({
        id: 1000 + db.rows.length,
        templateId: template.id,
        skillId: template.skillId,
        dimension: 'technical',
        text: template.text,
        status: 'answered',
        askedAt: new Date('2026-01-01'),
        answeredAt: null,
        telegramMessageId: null,
        answer: null,
      });
    }

    expect(await service.ask(NOON)).toContain('Все вопросы');
    expect(await build({ chatId: undefined }).service.ask(NOON)).toContain(
      'TELEGRAM_CHAT_ID',
    );
  });
});

describe('VectorInterviewService answers', () => {
  it('takes the next text as the answer, stores it as evidence, closes the question and starts a rebuild', async () => {
    const { service, db, profile, replies } = build();

    await service.ask(NOON);

    const answer = await replies.dispatch(
      'Три сделки по 100 тысяч, цикл 40 дней',
    );

    expect(answer).toContain('Записал');
    expect(db.rows[0]).toMatchObject({
      status: 'answered',
      answer: 'Три сделки по 100 тысяч, цикл 40 дней',
    });
    expect(db.evidence).toHaveLength(1);
    expect(db.evidence[0]).toMatchObject({
      sourceKey: 'interview',
      ref: `q${db.rows[0].id}`,
    });
    expect(String(db.evidence[0].text)).toContain('Ответ: Три сделки');
    expect(profile.rebuildSoon).toHaveBeenCalledTimes(1);
  });

  it('ignores text when nothing is open, and a Reply to some other message', async () => {
    const { service, db, replies, profile } = build();

    expect(await replies.dispatch('привет')).toBeNull();

    await service.ask(NOON);

    expect(await replies.dispatch('это про другое', 12345)).toBeNull();
    expect(db.rows[0].status).toBe('asked');
    expect(await replies.dispatch('ответ на мой вопрос', 501)).toContain(
      'Записал',
    );
    expect(profile.rebuildSoon).toHaveBeenCalledTimes(1);
  });

  it('hides a key pasted into an answer before it is stored', async () => {
    const { service, db, replies } = build();

    await service.ask(NOON);
    await replies.dispatch('ключ ghp_abcdefghijklmnopqrstuvwxyz0123 вот');

    expect(db.rows[0].answer).not.toContain('ghp_abcdef');
    expect(String(db.evidence[0].text)).not.toContain('ghp_abcdef');
  });

  it('skips by button or command, never asks that question again, and says so when there is nothing open', async () => {
    const { service, db, callbacks, commands } = build();

    await service.ask(NOON);

    const id = db.rows[0].id;

    expect(await callbacks.dispatch(`vec:skip:${id + 1}`)).toContain(
      'уже закрыт',
    );
    expect(await callbacks.dispatch(`vec:skip:${id}`)).toContain('Пропустил');
    expect(db.rows[0].status).toBe('skipped');
    expect(await commands.dispatch('/vector_skip', '')).toBe(
      'Открытого вопроса нет.',
    );

    await service.ask(hoursAfter(NOON, 4));

    expect(db.rows[1].templateId).not.toBe(db.rows[0].templateId);
  });
});

describe('VectorInterviewService commands', () => {
  it('/vector_ask asks, or repeats the open question instead of asking another', async () => {
    const { commands, db, sent } = build();

    expect(await commands.dispatch('/vector_ask', '')).toBe('Отправил вопрос.');
    expect(sent).toHaveLength(1);

    const again = (await commands.dispatch('/vector_ask', '')) ?? '';

    expect(again).toContain(`Вопрос №${db.rows[0].id} ждёт ответа`);
    expect(sent).toHaveLength(1);
  });

  it('/vector_interview shows and sets the pace, refusing nonsense', async () => {
    const { commands, settings } = build();

    expect(await commands.dispatch('/vector_interview', '')).toContain(
      'Вопросов в день: 2; часы: 10–20',
    );
    expect(await commands.dispatch('/vector_interview', '3')).toContain('до 3');
    expect(settings.questionsPerDay).toBe(3);
    expect(await commands.dispatch('/vector_interview', '9')).toContain(
      'Не больше',
    );
    expect(await commands.dispatch('/vector_interview', '0')).toContain(
      'выключено',
    );
    expect(await commands.dispatch('/vector_interview', '9-18')).toContain(
      'с 9 до 18',
    );
    expect(settings.questionFromHour).toBe(9);
    expect(await commands.dispatch('/vector_interview', '18-9')).toContain(
      'начало меньше конца',
    );
    expect(await commands.dispatch('/vector_interview', 'x')).toContain(
      'Не понял',
    );
  });

  it('shows the interview in /vector', async () => {
    const { service } = build();

    await service.tick(NOON);

    // statusLines() reads the real clock; pin only Date to NOON's day
    jest.useFakeTimers({
      now: NOON,
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
        'queueMicrotask',
        'performance',
        'hrtime',
      ],
    });

    let line: string;

    try {
      [line] = await service.statusLines();
    } finally {
      jest.useRealTimers();
    }

    expect(line).toContain('до 2 в день');
    expect(line).toContain('сегодня задано 1');
    expect(line).toContain('ждёт ответа вопрос №1');
  });
});

describe('localDay', () => {
  it('is the date in the zone, not in UTC', () => {
    expect(localDay(new Date('2026-12-18T22:30:00Z'), 'Europe/Moscow')).toBe(
      '2026-12-19',
    );
    expect(localDay(new Date('2026-12-18T22:30:00Z'), 'UTC')).toBe(
      '2026-12-18',
    );
  });
});
