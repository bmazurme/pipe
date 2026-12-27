import { IncomeProfileService } from './income-profile.service';
import { compileAnonymizer } from './income-anonymize';
import { NotAnonymizedError } from './income-anonymize';
import { IncomeProfileSources, type OwnerProfile } from './profile-sources';

const profile: OwnerProfile = {
  updatedAt: null,
  skills: [
    {
      name: 'Железо и САПР',
      area: 'Техническая компетенция',
      level: 4,
      confidence: 0.5,
    },
  ],
  directions: [],
};

function setup(
  dictionary = [{ term: 'bmazurme', placeholder: 'ANON_1' }],
  ownText = 'репозитории bmazurme',
) {
  const registry = new IncomeProfileSources();
  const income = {
    settings: jest.fn(async () => ({ profileText: ownText, hoursPerWeek: 10 })),
    anonymizer: jest.fn(async () => compileAnonymizer(dictionary)),
  };
  const assets = { find: jest.fn(async () => []) };
  const service = new IncomeProfileService(
    registry,
    income as never,
    assets as never,
  );

  return { registry, service };
}

describe('IncomeProfileService', () => {
  it('uses the first source that answers with a profile; the next one stays on standby and is not asked', async () => {
    const { registry, service } = setup();
    const second = { name: 'Other', read: jest.fn(async () => profile) };

    registry.register({ name: 'Vector', read: async () => profile });
    registry.register(second);

    const view = await service.view();

    expect(view.usedSource).toBe('Vector');
    expect(view.sources).toEqual([
      { name: 'Vector', state: 'ok', error: null },
      { name: 'Other', state: 'standby', error: null },
    ]);
    expect(second.read).not.toHaveBeenCalled();
  });

  it('goes on to the next source when one fails or has no profile, and names each', async () => {
    const { registry, service } = setup();

    registry.register({
      name: 'Broken',
      read: async () => Promise.reject(new Error('db down')),
    });
    registry.register({ name: 'Empty', read: async () => null });
    registry.register({ name: 'Vector', read: async () => profile });

    const view = await service.view();

    expect(view.usedSource).toBe('Vector');
    expect(view.sources.map((s) => [s.name, s.state, s.error])).toEqual([
      ['Broken', 'failed', 'db down'],
      ['Empty', 'empty', null],
      ['Vector', 'ok', null],
    ]);
  });

  it('with no source at all the profile is the owner’s own text — thinner, never empty — and it is anonymised', async () => {
    const { service } = setup();
    const view = await service.view();

    expect(view.usedSource).toBeNull();
    expect(view.preview.text).toContain('Навыки: источник профиля не ответил');
    expect(view.preview.text).toContain('репозитории ANON_1');
    expect(view.preview.leaks).toEqual([]);
    expect(await service.forLlm()).toContain('репозитории ANON_1');
  });

  it('refuses to hand the profile to a model when a dictionary word survived', async () => {
    const { service } = setup(undefined, 'см. bmazurme_tools');

    expect((await service.view()).preview.leaks).toEqual(['b…e (8)']);
    await expect(service.forLlm()).rejects.toThrow(NotAnonymizedError);
  });

  it('registers a source once even if a module registers twice', () => {
    const registry = new IncomeProfileSources();
    const source = { name: 'Vector', read: async () => null };

    registry.register(source);
    registry.register(source);

    expect(registry.list()).toHaveLength(1);
  });
});
