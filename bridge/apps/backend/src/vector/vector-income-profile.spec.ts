import { IncomeProfileSources } from '../income/profile-sources';
import { VectorIncomeProfile } from './vector-income-profile';

function setup(
  rows: Array<Record<string, unknown>>,
  lines: Array<Record<string, unknown>> = [],
) {
  const registry = new IncomeProfileSources();
  const skills = { find: jest.fn(async () => rows) };
  const forecast = { latest: jest.fn(async () => ({ runAt: null, lines })) };
  const source = new VectorIncomeProfile(
    skills as never,
    forecast as never,
    registry,
  );

  return { registry, source, skills };
}

describe('VectorIncomeProfile', () => {
  it('registers itself with Income at start-up', () => {
    const { registry, source } = setup([]);

    source.onModuleInit();

    expect(registry.list()).toEqual([source]);
  });

  it('has no profile while Vector has measured nothing', async () => {
    expect(await setup([]).source.read()).toBeNull();
  });

  it('hands over skill names, areas, levels and the top 3 directions — never the evidence or the model’s notes', async () => {
    const { source, skills } = setup(
      [
        {
          skillId: 'technical.hardware',
          level: 4,
          confidence: 0.5,
          updatedAt: new Date('2026-12-01'),
        },
        {
          skillId: 'technical.frontend',
          level: 3,
          confidence: 0.4,
          updatedAt: new Date('2026-12-20'),
        },
        {
          skillId: 'gone.skill',
          level: 5,
          confidence: 1,
          updatedAt: new Date('2026-12-21'),
        },
      ],
      [
        {
          horizon: 1,
          rank: 1,
          directionName: 'IoT / embedded',
          fit: 0.6,
          demand: 0.4,
          momentum: 0.1,
        },
        {
          horizon: 1,
          rank: 4,
          directionName: 'Четвёртое',
          fit: 0.2,
          demand: null,
          momentum: null,
        },
      ],
    );
    const profile = await source.read();

    expect(skills.find).toHaveBeenCalledWith({
      select: { skillId: true, level: true, confidence: true, updatedAt: true },
    });
    expect(profile?.updatedAt).toEqual(new Date('2026-12-21'));
    expect(profile?.skills.map((s) => s.level)).toEqual([4, 3]);
    expect(
      profile?.skills.every((s) => s.area.length > 0 && s.name.length > 0),
    ).toBe(true);
    expect(profile?.directions).toEqual([
      {
        horizonYears: 1,
        name: 'IoT / embedded',
        fit: 0.6,
        demand: 0.4,
        momentum: 0.1,
      },
    ]);
  });
});
