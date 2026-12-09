import { HabrLlmService } from './habr-llm.service';
import { DEFAULT_TOPICS } from './habr-defaults';

const items = [1, 2, 3, 4, 5].map((id) => ({
  id,
  title: `t${id}`,
  tags: [],
  preview: '',
  top: false,
}));
const answer = (ids: number[]) =>
  JSON.stringify(ids.map((id) => ({ id, score: 6, why: 'ок' })));

function make(replies: Array<string | null>, owner: number | null = 7) {
  const ask = jest.fn<Promise<string | null>, [Record<string, unknown>]>(
    async () => replies.shift() ?? null,
  );
  const service = new HabrLlmService(
    { ask } as any,
    { ownerId: async () => owner } as any,
  );

  return { service, ask };
}

describe('HabrLlmService', () => {
  const rate = (
    service: HabrLlmService,
    models = ['haiku', 'deepseek', 'qwen'],
  ) => service.rate(models, DEFAULT_TOPICS, [], items, 10);

  it('takes the first model that answers, in a toolless chat of its own purpose, for the owner', async () => {
    const { service, ask } = make([answer([1, 2, 3, 4, 5])]);
    const result = await rate(service);

    expect(result.model).toBe('haiku');
    expect(result.ratings.size).toBe(5);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toMatchObject({
      userId: 7,
      model: 'haiku',
      purpose: 'habr',
    });
  });

  it('asks the next model when one does not answer, and says which was skipped', async () => {
    const { service, ask } = make([null, answer([1, 2, 3, 4, 5])]);
    const result = await rate(service);

    expect(result.model).toBe('deepseek');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(result.status).toContain('haiku — не ответила');
  });

  it('asks the next model when one answers about too few articles or not in JSON', async () => {
    const { service } = make(['не могу', answer([1, 2]), answer([1, 2, 3])]);
    const result = await rate(service);

    expect(result.model).toBe('qwen');
    expect(result.ratings.size).toBe(3);
  });

  it('gives nothing, and the reasons, when every model fails', async () => {
    const { service, ask } = make([null, null, null]);
    const result = await rate(service);

    expect(result.model).toBeNull();
    expect(result.ratings.size).toBe(0);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(result.status).toContain('по темам');
  });

  it('ignores models it does not know and asks nobody without models, items or an owner', async () => {
    const withUnknown = make([answer([1, 2, 3, 4, 5])]);

    expect((await rate(withUnknown.service, ['llama', 'gpt'])).model).toBe(
      'gpt',
    );
    expect(withUnknown.ask).toHaveBeenCalledTimes(1);

    const nobody = make([answer([1, 2, 3, 4, 5])]);

    expect((await rate(nobody.service, ['llama'])).model).toBeNull();
    expect(
      (await nobody.service.rate(['haiku'], DEFAULT_TOPICS, [], [])).model,
    ).toBeNull();
    expect(nobody.ask).not.toHaveBeenCalled();

    const noOwner = make([answer([1, 2, 3, 4, 5])], null);

    expect((await rate(noOwner.service)).status).toContain('владельца');
    expect(noOwner.ask).not.toHaveBeenCalled();
  });
});
