import { compileAnonymizer } from './income-anonymize';
import { IncomeLlmService } from './income-llm.service';

function setup(
  options: {
    models?: string[];
    limit?: number;
    answers?: Array<string | null>;
    owner?: number | null;
    used?: number;
  } = {},
) {
  const answers = [...(options.answers ?? ['ok'])];
  let used = options.used ?? 0;
  const limit = options.limit ?? 300;
  const oneShot = { ask: jest.fn(async () => answers.shift() ?? null) };
  const access = {
    ownerId: jest.fn(async () =>
      options.owner === undefined ? 1 : options.owner,
    ),
  };
  const income = {
    settings: jest.fn(async () => ({
      models: options.models ?? ['haiku', 'deepseek'],
      weeklyLlmLimit: limit,
      timezone: 'Europe/Moscow',
    })),
    anonymizer: jest.fn(async () =>
      compileAnonymizer([{ term: 'bmazurme', placeholder: 'ANON_1' }]),
    ),
  };
  const usage = {
    findOne: jest.fn(async () => ({ calls: used })),
    query: jest.fn(async (_sql: string, params: [string, number]) => {
      if (used >= params[1]) return [];
      used += 1;

      return [{ calls: used }];
    }),
  };
  const service = new IncomeLlmService(
    oneShot as never,
    access as never,
    income as never,
    usage as never,
  );

  return { service, oneShot, usage, used: () => used };
}

describe('IncomeLlmService', () => {
  it('sends the prompt anonymised as a toolless «income» chat and gives the answer back with the real words', async () => {
    const { service, oneShot } = setup({ answers: ['для ANON_1: идея'] });
    const outcome = await service.ask(
      't',
      'профиль bmazurme',
      (answer) => answer,
    );

    expect(oneShot.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'haiku',
        purpose: 'income',
        prompt: 'профиль ANON_1',
      }),
    );
    expect(outcome).toEqual({
      ok: true,
      value: 'для bmazurme: идея',
      model: 'haiku',
      status: 'ответила haiku',
    });
  });

  it('refuses to send a prompt in which a dictionary word survived — no model is asked, nothing is counted', async () => {
    const { service, oneShot, used } = setup();
    const outcome = await service.ask('t', 'bmazurme_tools', (a) => a);

    expect(outcome).toMatchObject({ ok: false, reason: 'anonymize' });
    expect(oneShot.ask).not.toHaveBeenCalled();
    expect(used()).toBe(0);
  });

  it('goes to the next model when one does not answer or answers unusably, and counts every attempt', async () => {
    const { service, used } = setup({
      models: ['haiku', 'deepseek', 'qwen'],
      answers: [null, 'мусор', 'годно'],
    });
    const outcome = await service.ask('t', 'x', (answer) =>
      answer === 'годно' ? answer : null,
    );

    expect(outcome).toMatchObject({
      ok: true,
      model: 'qwen',
      status:
        'ответила qwen (до неё: haiku — не ответила; deepseek — ответ не разобран)',
    });
    expect(used()).toBe(3);
  });

  it('stops at the weekly limit, says so, and asks no model past it', async () => {
    const { service, oneShot } = setup({ limit: 1, answers: [null, 'годно'] });
    const outcome = await service.ask('t', 'x', (a) => a);

    expect(oneShot.ask).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ ok: false, reason: 'budget' });
    expect((outcome as { status: string }).status).toContain(
      'недельный лимит запросов (1) исчерпан',
    );
  });

  it('a limit of 0 means no model at all', async () => {
    const { service, oneShot, usage } = setup({ limit: 0 });

    expect(await service.ask('t', 'x', (a) => a)).toMatchObject({
      ok: false,
      reason: 'budget',
    });
    expect(oneShot.ask).not.toHaveBeenCalled();
    expect(usage.query).not.toHaveBeenCalled();
  });

  it('says when every model failed, when there are none, and when there is no owner', async () => {
    expect(
      await setup({ answers: [null, null] }).service.ask('t', 'x', (a) => a),
    ).toMatchObject({ ok: false, reason: 'models' });
    expect(
      await setup({ models: [] }).service.ask('t', 'x', (a) => a),
    ).toMatchObject({
      ok: false,
      reason: 'models',
      status: 'в настройках не задано ни одной модели',
    });
    expect(
      await setup({ owner: null }).service.ask('t', 'x', (a) => a),
    ).toMatchObject({ ok: false, reason: 'owner' });
  });

  it('shows the week’s budget', async () => {
    const { service } = setup({ used: 12, limit: 300 });

    expect(await service.budget(new Date('2026-12-27T10:00:00Z'))).toEqual({
      week: '2026-12-21',
      used: 12,
      limit: 300,
    });
  });
});
