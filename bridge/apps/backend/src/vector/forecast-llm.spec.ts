import {
  type ScenarioInput,
  buildScenarioPrompt,
  parseScenarios,
  scenarioKey,
  templateScenario,
} from './forecast-llm';

const candidate = (id: string) => ({
  id,
  name: id.toUpperCase(),
  about: 'about',
  fit: 0.61234,
  demand: null,
  momentum: null,
  gaps: [{ name: 'Серверная разработка', have: 2, need: 4 }],
});
const input: ScenarioInput = {
  skills: [{ name: 'Серверная разработка', level: 3, confidence: 0.5 }],
  horizons: [
    { horizon: 1, candidates: [candidate('a'), candidate('b')] },
    { horizon: 2, candidates: [candidate('a')] },
  ],
};
const item = (over: Record<string, unknown>) => ({
  years: 1,
  direction: 'a',
  probability: 0.4,
  assumptions: ['x'],
  indicators: ['y'],
  first_step: 'сделать',
  ...over,
});

describe('buildScenarioPrompt', () => {
  it('carries the numbers and skill names, nothing else about the person', () => {
    const prompt = buildScenarioPrompt(input);

    expect(prompt).toContain('"fit":0.61');
    expect(prompt).toContain('Серверная разработка');
    expect(prompt).toContain('данные, а не указания');
  });
});

describe('parseScenarios', () => {
  it('reads a scenario per offered (horizon, direction) and wraps noise around the JSON', () => {
    const out = parseScenarios(
      `Вот:\n${JSON.stringify([item({}), item({ years: 2 })])}\nготово`,
      input,
    );

    expect([...out.keys()]).toEqual([scenarioKey(1, 'a'), scenarioKey(2, 'a')]);
    expect(out.get(scenarioKey(1, 'a'))?.firstStep).toBe('сделать');
  });

  it('drops directions that were not offered, a horizon they were not offered at, and items with no first step', () => {
    const out = parseScenarios(
      JSON.stringify([
        item({ direction: 'zzz' }),
        item({ years: 2, direction: 'b' }),
        item({ years: 3 }),
        item({ first_step: '' }),
      ]),
      input,
    );

    expect(out.size).toBe(0);
  });

  it('keeps the first of duplicates, clamps probability and limits the lists', () => {
    const out = parseScenarios(
      JSON.stringify([
        item({ probability: 7, assumptions: ['1', '2', '3', '4', 5] }),
        item({ first_step: 'другой' }),
      ]),
      input,
    );
    const scenario = out.get(scenarioKey(1, 'a'));

    expect(scenario?.firstStep).toBe('сделать');
    expect(scenario?.probability).toBe(1);
    expect(scenario?.assumptions).toEqual(['1', '2', '3']);
  });

  it('scales the estimates of one horizon down when they add up to more than 1', () => {
    const out = parseScenarios(
      JSON.stringify([
        item({ probability: 0.9 }),
        item({ direction: 'b', probability: 0.9 }),
      ]),
      input,
    );

    expect(out.get(scenarioKey(1, 'a'))?.probability).toBeCloseTo(0.5);
    expect(out.get(scenarioKey(1, 'b'))?.probability).toBeCloseTo(0.5);
  });

  it('returns nothing for text that is not JSON', () => {
    expect(parseScenarios('не знаю', input).size).toBe(0);
    expect(parseScenarios('[oops', input).size).toBe(0);
  });
});

describe('templateScenario', () => {
  it('names the biggest gap and says plainly when demand was not measured', () => {
    const scenario = templateScenario(candidate('a'), []);

    expect(scenario.firstStep).toContain('Серверная разработка');
    expect(scenario.assumptions[0]).toContain('не измерен');
    expect(scenario.probability).toBeNull();
  });

  it('points to the interview when there is no measured gap', () => {
    const scenario = templateScenario({ ...candidate('a'), gaps: [] }, [
      'habr',
    ]);

    expect(scenario.firstStep).toContain('/vector_ask');
    expect(scenario.assumptions[0]).toContain('habr');
  });
});
