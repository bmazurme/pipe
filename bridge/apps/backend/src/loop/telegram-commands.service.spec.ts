import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
  TelegramReplyRegistry,
} from './telegram-callbacks';
import { TelegramCommandsService } from './telegram-commands.service';

function setup() {
  const loop = { statusText: jest.fn().mockResolvedValue('STATUS') };
  const telegram = {
    chatId: () => '42',
    send: jest.fn().mockResolvedValue(true),
    answerCallback: jest.fn().mockResolvedValue(undefined),
  };

  const merges = { merge: jest.fn().mockResolvedValue('MERGED') };
  const boards = {
    approveFromTelegram: jest.fn().mockResolvedValue('APPROVED'),
  };

  return {
    service: new TelegramCommandsService(
      loop as never,
      telegram as never,
      merges as never,
      boards as never,
    ),
    telegram,
    merges,
    boards,
  };
}

const msg = (text: string, id = 42) => ({ message: { text, chat: { id } } });

describe('TelegramCommandsService', () => {
  it('answers /status with the loop status', async () => {
    const { service, telegram } = setup();

    await service.handle(msg('/status'));

    expect(telegram.send).toHaveBeenCalledWith('STATUS');
  });

  it('accepts the @botname suffix and is case-insensitive', async () => {
    const { service, telegram } = setup();

    await service.handle(msg('/STATUS@ntlstl_bot'));

    expect(telegram.send).toHaveBeenCalledWith('STATUS');
  });

  it('answers /help and /start with the help text', async () => {
    const { service, telegram } = setup();

    await service.handle(msg('/help'));
    await service.handle(msg('/start'));

    expect(telegram.send).toHaveBeenCalledTimes(2);
  });

  it('ignores other chats, unknown commands and non-text updates', async () => {
    const { service, telegram } = setup();

    await service.handle(msg('/status', 7));
    await service.handle(msg('hello'));
    await service.handle({});

    expect(telegram.send).not.toHaveBeenCalled();
  });
});

describe('TelegramCommandsService callbacks', () => {
  const press = (data: string, chat = 42) => ({
    callback_query: { id: 'cb1', data, message: { chat: { id: chat } } },
  });

  it('merges on a valid merge button from the owner chat and reports the outcome', async () => {
    const { service, telegram, merges } = setup();

    await service.handle(press('merge:12:abc1234'));

    expect(merges.merge).toHaveBeenCalledWith(12, 'abc1234');
    expect(telegram.answerCallback).toHaveBeenCalledWith(
      'cb1',
      expect.any(String),
    );
    expect(telegram.send).toHaveBeenCalledWith('MERGED');
  });

  it('ignores a press from any other chat', async () => {
    const { service, merges, telegram } = setup();

    await service.handle(press('merge:12:abc1234', 7));

    expect(merges.merge).not.toHaveBeenCalled();
    expect(telegram.answerCallback).not.toHaveBeenCalled();
  });

  it('ignores malformed or unknown callback data', async () => {
    const { service, merges } = setup();

    for (const data of [
      'merge:12',
      'merge:x:abc1234',
      'delete:1:abc1234',
      'merge:12:ZZZZZZZ',
      '',
    ]) {
      await service.handle(press(data));
    }

    expect(merges.merge).not.toHaveBeenCalled();
  });

  describe('the board update button', () => {
    const press = (data: string, chat = 42) => ({
      callback_query: { id: 'q1', data, message: { chat: { id: chat } } },
    });

    it('lets the owner allow an update of a board at the commit shown on the button', async () => {
      const { service, telegram, boards } = setup();

      await service.handle(press('su:ubuntu-red:c823ea5'));

      expect(boards.approveFromTelegram).toHaveBeenCalledWith(
        'ubuntu-red',
        'c823ea5',
      );
      expect(telegram.send).toHaveBeenCalledWith('APPROVED');
    });

    it('ignores the button from any chat but the owner’s, and a malformed one', async () => {
      const { service, telegram, boards } = setup();

      await service.handle(press('su:ubuntu-red:c823ea5', 7));
      await service.handle(press('su:bad host:c823ea5'));
      await service.handle(press('su:ubuntu-red:xyz'));

      expect(boards.approveFromTelegram).not.toHaveBeenCalled();
      expect(telegram.send).not.toHaveBeenCalled();
    });
  });
});

describe('TelegramCommandsService kill-switch', () => {
  function withControl() {
    const control = {
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(true),
    };
    const base = setup();
    const service = new TelegramCommandsService(
      { statusText: jest.fn() } as never,
      base.telegram as never,
      base.merges as never,
      base.boards as never,
      control as never,
    );

    return { service, control, telegram: base.telegram };
  }

  it('/pause stops the automation with the given reason, and says what it does and does not stop', async () => {
    const { service, control, telegram } = withControl();

    await service.handle(msg('/pause идёт релиз, не трогать'));

    expect(control.pause).toHaveBeenCalledWith(
      'идёт релиз, не трогать',
      'telegram',
    );
    expect(telegram.send).toHaveBeenCalledWith(
      expect.stringContaining('на паузе'),
    );
    expect(telegram.send).toHaveBeenCalledWith(
      expect.stringContaining('/resume'),
    );
  });

  it('/pause without a reason still records one', async () => {
    const { service, control } = withControl();

    await service.handle(msg('/pause'));

    expect(control.pause).toHaveBeenCalledWith(
      'остановлено командой /pause',
      'telegram',
    );
  });

  it('/resume continues, and says when there was nothing to resume', async () => {
    const { service, control, telegram } = withControl();

    await service.handle(msg('/resume'));
    expect(telegram.send).toHaveBeenLastCalledWith(
      expect.stringContaining('продолжает'),
    );

    control.resume.mockResolvedValue(false);
    await service.handle(msg('/resume'));
    expect(telegram.send).toHaveBeenLastCalledWith(
      expect.stringContaining('не была на паузе'),
    );
  });

  it('ignores the commands from anyone but the owner chat', async () => {
    const { service, control } = withControl();

    await service.handle(msg('/pause', 999));
    await service.handle(msg('/resume', 999));

    expect(control.pause).not.toHaveBeenCalled();
    expect(control.resume).not.toHaveBeenCalled();
  });
});

describe('TelegramCommandsService: the router', () => {
  const cb = (data: string, id = 42) => ({
    callback_query: { id: 'q1', data, message: { chat: { id } } },
  });

  function withRouter() {
    const router = {
      statusText: jest.fn().mockResolvedValue('ROUTER STATUS'),
      requestFromTelegram: jest.fn().mockResolvedValue('REQUESTED'),
    };
    const telegram = {
      chatId: () => '42',
      send: jest.fn().mockResolvedValue(true),
      sendWithButtons: jest.fn().mockResolvedValue(true),
      answerCallback: jest.fn().mockResolvedValue(undefined),
    };
    const service = new TelegramCommandsService(
      {} as never,
      telegram as never,
      {} as never,
      {} as never,
      undefined,
      router as never,
    );

    return { service, router, telegram };
  }

  afterEach(() => jest.useRealTimers());

  it('/router shows the state with a button that only asks the question', async () => {
    const { service, telegram, router } = withRouter();

    await service.handle(msg('/router'));

    expect(router.statusText).toHaveBeenCalled();
    expect(telegram.sendWithButtons).toHaveBeenCalledWith('ROUTER STATUS', [
      [{ text: '🔄 Перезагрузить роутер', callback_data: 'rr:ask' }],
    ]);
    expect(router.requestFromTelegram).not.toHaveBeenCalled();
  });

  it('the first press asks for a confirmation, with a button that carries the minute it was asked in', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-03T12:00:30Z'));
    const { service, telegram, router } = withRouter();

    await service.handle(cb('rr:ask'));

    const [text, buttons] = telegram.sendWithButtons.mock.calls[0];

    expect(text).toContain('Перезагрузить роутер?');
    expect(buttons[0][0].callback_data).toBe(
      `rr:go:${Math.floor(new Date('2026-11-03T12:00:30Z').getTime() / 60_000)}`,
    );
    expect(buttons[0][1].callback_data).toBe('rr:no');
    expect(router.requestFromTelegram).not.toHaveBeenCalled();
  });

  it('the confirmation asks for the reboot and sends what the service answered', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-03T12:03:00Z'));
    const { service, telegram, router } = withRouter();
    const asked = Math.floor(
      new Date('2026-11-03T12:00:30Z').getTime() / 60_000,
    );

    await service.handle(cb(`rr:go:${asked}`));

    expect(router.requestFromTelegram).toHaveBeenCalledTimes(1);
    expect(telegram.send).toHaveBeenCalledWith('REQUESTED');
  });

  it('refuses a confirmation older than five minutes', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-03T12:10:00Z'));
    const { service, telegram, router } = withRouter();
    const asked = Math.floor(
      new Date('2026-11-03T12:00:30Z').getTime() / 60_000,
    );

    await service.handle(cb(`rr:go:${asked}`));

    expect(router.requestFromTelegram).not.toHaveBeenCalled();
    expect(telegram.answerCallback).toHaveBeenCalledWith(
      'q1',
      'Кнопка устарела',
    );
    expect(telegram.send).toHaveBeenCalledWith(
      expect.stringContaining('устарела'),
    );
  });

  it('cancel does nothing but answer', async () => {
    const { service, telegram, router } = withRouter();

    await service.handle(cb('rr:no'));

    expect(telegram.answerCallback).toHaveBeenCalledWith('q1', 'Отменено');
    expect(router.requestFromTelegram).not.toHaveBeenCalled();
  });

  it("ignores the presses from any chat but the owner's", async () => {
    const { service, router, telegram } = withRouter();

    await service.handle(cb('rr:go:1', 999));
    await service.handle(cb('rr:ask', 999));

    expect(router.requestFromTelegram).not.toHaveBeenCalled();
    expect(telegram.sendWithButtons).not.toHaveBeenCalled();
  });

  it('knows nothing of the router when the service is not there', async () => {
    const { service, telegram } = setup();

    await service.handle(msg('/router'));

    expect(telegram.send).not.toHaveBeenCalled();
  });
});

describe('TelegramCommandsService with the second factor on', () => {
  const msg = (text: string, id = 42) => ({ message: { text, chat: { id } } });
  const cb = (data: string, id = 42) => ({
    callback_query: { id: 'q1', data, message: { chat: { id } } },
  });
  const asked = () => Math.floor(Date.now() / 60_000);

  function withStepUp(enabled = true) {
    const router = {
      statusText: jest.fn().mockResolvedValue('ROUTER STATUS'),
      requestFromTelegram: jest.fn().mockResolvedValue('REQUESTED'),
    };
    const telegram = {
      chatId: () => '42',
      send: jest.fn().mockResolvedValue(true),
      sendWithButtons: jest.fn().mockResolvedValue(true),
      answerCallback: jest.fn().mockResolvedValue(undefined),
    };
    const stepUp = {
      isEnabled: jest.fn().mockResolvedValue(enabled),
      verifyFactor: jest.fn().mockResolvedValue('totp'),
      audit: jest.fn(),
    };
    const access = { ownerId: jest.fn().mockResolvedValue(1) };
    const service = new TelegramCommandsService(
      {} as never,
      telegram as never,
      {} as never,
      {} as never,
      undefined,
      router as never,
      undefined,
      stepUp as never,
      access as never,
    );

    return { service, router, telegram, stepUp };
  }

  afterEach(() => jest.useRealTimers());

  it('the confirmed button asks for a code instead of rebooting', async () => {
    const { service, router, telegram } = withStepUp();

    await service.handle(cb(`rr:go:${asked()}`));

    expect(router.requestFromTelegram).not.toHaveBeenCalled();
    expect(telegram.send).toHaveBeenCalledWith(
      expect.stringContaining('/confirm'),
    );
  });

  it('reboots once the right code arrives, and audits it', async () => {
    const { service, router, stepUp, telegram } = withStepUp();

    await service.handle(cb(`rr:go:${asked()}`));
    await service.handle(msg('/confirm 123456'));

    expect(stepUp.verifyFactor).toHaveBeenCalledWith(1, '123456');
    expect(router.requestFromTelegram).toHaveBeenCalledTimes(1);
    expect(telegram.send).toHaveBeenCalledWith('REQUESTED');
    expect(stepUp.audit).toHaveBeenCalledWith(
      'warn',
      'stepup.telegram',
      expect.any(String),
      { userId: 1 },
    );
  });

  it('a wrong code reboots nothing and keeps the action waiting', async () => {
    const { service, router, stepUp } = withStepUp();

    stepUp.verifyFactor.mockRejectedValueOnce(new Error('wrong'));
    await service.handle(cb(`rr:go:${asked()}`));
    await service.handle(msg('/confirm 000000'));

    expect(router.requestFromTelegram).not.toHaveBeenCalled();

    await service.handle(msg('/confirm 123456'));

    expect(router.requestFromTelegram).toHaveBeenCalledTimes(1);
  });

  it('the code works once: the action is spent after the reboot', async () => {
    const { service, router } = withStepUp();

    await service.handle(cb(`rr:go:${asked()}`));
    await service.handle(msg('/confirm 123456'));
    await service.handle(msg('/confirm 123456'));

    expect(router.requestFromTelegram).toHaveBeenCalledTimes(1);
  });

  it('a /confirm with nothing waiting does nothing', async () => {
    const { service, router, stepUp, telegram } = withStepUp();

    await service.handle(msg('/confirm 123456'));

    expect(stepUp.verifyFactor).not.toHaveBeenCalled();
    expect(router.requestFromTelegram).not.toHaveBeenCalled();
    expect(telegram.send).toHaveBeenCalledWith('Нечего подтверждать.');
  });

  it('the wait ends after five minutes', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-03T12:00:00Z'));
    const { service, router, stepUp } = withStepUp();

    await service.handle(cb(`rr:go:${asked()}`));
    jest.setSystemTime(new Date('2026-11-03T12:06:00Z'));
    await service.handle(msg('/confirm 123456'));

    expect(stepUp.verifyFactor).not.toHaveBeenCalled();
    expect(router.requestFromTelegram).not.toHaveBeenCalled();
  });

  it("does not take a /confirm from any chat but the owner's", async () => {
    const { service, router } = withStepUp();

    await service.handle(cb(`rr:go:${asked()}`));
    await service.handle(msg('/confirm 123456', 999));

    expect(router.requestFromTelegram).not.toHaveBeenCalled();
  });

  it('reboots straight away while two-factor is not set up', async () => {
    const { service, router } = withStepUp(false);

    await service.handle(cb(`rr:go:${asked()}`));

    expect(router.requestFromTelegram).toHaveBeenCalledTimes(1);
  });
});

describe('TelegramCommandsService commands of other modules', () => {
  function withRegistry() {
    const registry = new TelegramCommandRegistry();
    const loop = { statusText: jest.fn().mockResolvedValue('STATUS') };
    const telegram = {
      chatId: () => '42',
      send: jest.fn().mockResolvedValue(true),
      answerCallback: jest.fn().mockResolvedValue(undefined),
    };
    const service = new TelegramCommandsService(
      loop as never,
      telegram as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      registry,
    );

    return { service, telegram, registry };
  }

  it('hands a registered command, with its arguments, to its module and sends the answer', async () => {
    const { service, telegram, registry } = withRegistry();

    registry.register('/habr_stop', async (args) => `stopped ${args}`);
    await service.handle(msg('/habr_stop@ntlstl_bot  Крипто*  слово'));

    expect(telegram.send).toHaveBeenCalledWith('stopped Крипто* слово');
  });

  it('stays silent for a command nobody owns, and does not answer a stranger', async () => {
    const { service, telegram, registry } = withRegistry();

    registry.register('/habr', async () => 'HABR');
    await service.handle(msg('/nothing'));
    await service.handle(msg('/habr', 7));

    expect(telegram.send).not.toHaveBeenCalled();
  });

  it('lists the registered commands under /help', async () => {
    const { service, telegram, registry } = withRegistry();

    registry.register('/habr', async () => '');
    registry.register('/habr_now', async () => '');
    await service.handle(msg('/help'));

    expect(telegram.send).toHaveBeenCalledWith(
      expect.stringContaining('Ещё: /habr /habr_now'),
    );
  });
});

describe('TelegramCommandsService: the Habr digest buttons', () => {
  function withHabr() {
    const telegram = {
      chatId: () => '42',
      send: jest.fn().mockResolvedValue(true),
      answerCallback: jest.fn().mockResolvedValue(undefined),
    };
    const callbacks = new TelegramCallbackRegistry();
    const habr = jest.fn(async (rest: string) => `учёл ${rest}`);

    callbacks.register('habr', habr);
    callbacks.register('plan', async () => 'PLAN');

    const service = new TelegramCommandsService(
      {} as never,
      telegram as never,
      { merge: jest.fn() } as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      callbacks,
    );

    return { service, telegram, habr };
  }
  const press = (data: string, chat: number, from?: number) => ({
    callback_query: {
      id: 'q1',
      data,
      from: from === undefined ? undefined : { id: from },
      message: { chat: { id: chat } },
    },
  });

  it('takes a vote from the digest group when the owner pressed it, and answers with a toast, not a message', async () => {
    const { service, telegram, habr } = withHabr();

    await service.handle(press('habr:up:123456', -100500, 42));

    expect(habr).toHaveBeenCalledWith('up:123456');
    expect(telegram.answerCallback).toHaveBeenCalledWith(
      'q1',
      'учёл up:123456',
    );
    expect(telegram.send).not.toHaveBeenCalled();
  });

  it('takes it from the owner chat too, still as a toast', async () => {
    const { service, telegram, habr } = withHabr();

    await service.handle(press('habr:down:7777', 42));

    expect(habr).toHaveBeenCalledWith('down:7777');
    expect(telegram.send).not.toHaveBeenCalled();
  });

  it('ignores a vote from someone else in the group, and every other button from outside the owner chat', async () => {
    const { service, telegram, habr } = withHabr();

    await service.handle(press('habr:up:123456', -100500, 99));
    await service.handle(press('habr:up:123456', -100500));
    await service.handle(press('plan:ok:1', -100500, 42));

    expect(habr).not.toHaveBeenCalled();
    expect(telegram.answerCallback).not.toHaveBeenCalled();
    expect(telegram.send).not.toHaveBeenCalled();
  });
});

describe('TelegramCommandsService: free text', () => {
  function withReplies() {
    const base = setup();
    const replies = new TelegramReplyRegistry();
    const service = new TelegramCommandsService(
      { statusText: jest.fn().mockResolvedValue('STATUS') } as never,
      base.telegram as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      replies,
    );

    return { service, replies, telegram: base.telegram };
  }

  it('hands a plain message, and the message it replies to, to the module that waits for it, and sends its answer', async () => {
    const { service, replies, telegram } = withReplies();
    const handler = jest.fn(async () => 'записал');

    replies.register('vector', handler);

    await service.handle({
      message: {
        text: 'три сделки в месяц',
        chat: { id: 42 },
        reply_to_message: { message_id: 99 },
      },
    });

    expect(handler).toHaveBeenCalledWith({
      text: 'три сделки в месяц',
      replyToMessageId: 99,
    });
    expect(telegram.send).toHaveBeenCalledWith('записал');
  });

  it('stays silent when no module takes the text, when it is from another chat, and when nobody listens at all', async () => {
    const { service, replies, telegram } = withReplies();

    replies.register('vector', async () => null);
    await service.handle({ message: { text: 'привет', chat: { id: 42 } } });
    await service.handle({ message: { text: 'привет', chat: { id: 7 } } });

    const plain = setup();

    await plain.service.handle(msg('привет'));

    expect(telegram.send).not.toHaveBeenCalled();
    expect(plain.telegram.send).not.toHaveBeenCalled();
  });

  it('does not treat a command as an answer', async () => {
    const { service, replies } = withReplies();
    const handler = jest.fn(async () => 'x');

    replies.register('vector', handler);
    await service.handle(msg('/status'));

    expect(handler).not.toHaveBeenCalled();
  });
});
