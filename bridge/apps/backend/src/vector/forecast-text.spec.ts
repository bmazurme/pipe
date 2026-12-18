import { type ForecastLine, directionsText } from './forecast-text';

const line = (over: Partial<ForecastLine> = {}): ForecastLine => ({
  horizon: 1,
  rank: 1,
  directionName: 'DevOps / SRE',
  fit: 0.62,
  coverage: 0.5,
  demand: 0.8,
  momentum: null,
  sources: ['habr'],
  gaps: [{ skillId: 'technical.infra', have: 2, need: 4 }],
  unknown: ['technical.security'],
  method: 'rules',
  probability: null,
  assumptions: ['спрос не упадёт'],
  indicators: ['доля растёт'],
  firstStep: 'сделать проект',
  ...over,
});

describe('directionsText', () => {
  it('says there is no forecast yet and how to get one', () => {
    expect(directionsText([], null, null)).toContain('строится сам');
  });

  it('shows fit, coverage, demand, honest «no trend yet», gaps and what is not measured', () => {
    const text = directionsText(
      [line()],
      new Date('2026-12-18T00:00:00Z'),
      null,
    );

    expect(text).toContain('подходит на 62%');
    expect(text).toContain('замерено 50%');
    expect(text).toContain('динамики пока нет');
    expect(text).toContain('Инфраструктура и эксплуатация 2→4');
    expect(text).toContain('Не измерено: Безопасность');
    expect(text).toContain('Первый шаг: сделать проект');
    expect(text).toContain('расчёт от 2026-12-18');
  });

  it('says demand was not measured instead of showing a number', () => {
    expect(
      directionsText([line({ demand: null, sources: [] })], null, null),
    ).toContain('спрос не измерен');
  });

  it('labels the model’s probability as its own estimate and shows assumptions only in the one-horizon view', () => {
    const lines = [line({ probability: 0.35 })];

    expect(directionsText(lines, null, null)).toContain('оценка модели: 35%');
    expect(directionsText(lines, null, null)).not.toContain('Допущения');
    expect(directionsText(lines, null, 1)).toContain(
      'Допущения: спрос не упадёт',
    );
  });

  it('shows the top three per horizon and one horizon on request, within Telegram’s limit', () => {
    const many = [1, 2, 3, 4].flatMap((rank) =>
      [1, 2, 3].map((horizon) => line({ rank, horizon })),
    );
    const all = directionsText(many, null, null);
    const two = directionsText(many, null, 2);

    expect(all.match(/Через/g)?.length).toBe(3);
    expect(all).not.toContain('4. ');
    expect(two.match(/Через/g)?.length).toBe(1);
    expect(all.length).toBeLessThanOrEqual(3800);
  });

  it('marks the directions the owner is interested in with a star', () => {
    const text = directionsText([line({ interested: true })], null, null);

    expect(text).toContain('1. ★ DevOps / SRE');
    expect(directionsText([line()], null, null)).not.toContain('★ DevOps');
  });

  it('says what the module will ask about on its own: the unmeasured skills of the best directions', () => {
    const text = directionsText(
      [line({ unknown: ['technical.security', 'sales.discovery'] })],
      null,
      null,
    );

    expect(text).toContain('Не хватает данных по: Безопасность');
    expect(text).toContain('спрошу об этом в вопросах интервью');
    expect(directionsText([line({ unknown: [] })], null, null)).not.toContain(
      'Не хватает данных по',
    );
  });
});
