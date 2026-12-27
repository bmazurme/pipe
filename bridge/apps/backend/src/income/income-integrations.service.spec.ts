import { SystemFactsSources } from '../chat/system-facts-sources';
import { InboxSources } from '../inbox/inbox-sources';
import { compileAnonymizer } from './income-anonymize';
import { IncomeIntegrationsService } from './income-integrations.service';

function setup(
  options: {
    owner?: boolean;
    dictionary?: Array<{ term: string; placeholder: string }>;
    ideaTitle?: string;
  } = {},
) {
  const inbox = new InboxSources();
  const facts = new SystemFactsSources();
  const ideas = [
    {
      title: options.ideaTitle ?? 'Корпуса для bmazurme',
      status: 'new',
      problem: 'p',
      createdAt: new Date('2026-12-28T08:00:00Z'),
    },
  ];
  const service = new IncomeIntegrationsService(
    {
      settings: jest.fn(async () => ({ lastIdeasStatus: null })),
      anonymizer: jest.fn(async () =>
        compileAnonymizer(
          options.dictionary ?? [{ term: 'bmazurme', placeholder: 'ANON_1' }],
        ),
      ),
    } as never,
    { budget: jest.fn(async () => ({ used: 1, limit: 300 })) } as never,
    { forPrompt: jest.fn(async () => '') } as never,
    { isOwner: jest.fn(async () => options.owner ?? true) } as never,
    { find: jest.fn(async () => ideas) } as never,
    { find: jest.fn(async () => []) } as never,
    {
      find: jest.fn(async () => [
        {
          key: 'market:himalayas',
          lastError: 'x',
          lastOkAt: null,
          firstAttemptAt: new Date('2026-12-01'),
        },
      ]),
    } as never,
    inbox,
    facts,
  );

  service.onModuleInit();

  return { service, inbox, facts };
}

const NOW = new Date('2026-12-28T12:00:00Z');

describe('IncomeIntegrationsService', () => {
  it('registers itself with the Inbox and as a chat topic', () => {
    const { inbox, facts, service } = setup();

    expect(inbox.list()).toEqual([service]);
    expect(facts.topics.map((t) => t.name)).toEqual(['income']);
  });

  it('Inbox: the owner’s items, with the board’s shown name; nothing for anyone else', async () => {
    const { service } = setup();

    expect((await service.items(1, NOW)).map((i) => i.title)).toEqual([
      'Доход: 1 новая идея ждёт 👍/👎',
      'Доход: не читаются источники — Himalayas',
    ]);
    expect(await setup({ owner: false }).service.items(2, NOW)).toEqual([]);
  });

  it('chat: the facts go out through the module’s dictionary', async () => {
    const { facts } = setup();
    const text = await facts.topics[0].render(1, NOW);

    expect(text).toContain('Корпуса для ANON_1');
    expect(text).not.toContain('bmazurme');
  });

  it('chat: facts in which a dictionary word survived are withheld, and that is said', async () => {
    const { facts } = setup({ ideaTitle: 'Корпуса bmazurme_tools' });
    const text = await facts.topics[0].render(1, NOW);

    expect(text).toContain('не переданы модели');
    expect(text).not.toContain('bmazurme_tools');
  });

  it('chat: nothing for anyone but the owner', async () => {
    expect(
      await setup({ owner: false }).facts.topics[0].render(2, NOW),
    ).toBeNull();
  });
});
