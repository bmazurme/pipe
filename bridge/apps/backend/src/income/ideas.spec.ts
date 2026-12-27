import { developPrompt, ideasPrompt, parseIdeas } from './ideas';

const idea = {
  title: 'Печать корпусов под заказ',
  problem: 'Малым сериям электроники нужны корпуса',
  audience: 'Мастерские',
  whyOwner: 'Voron, Fusion',
  firstStep: 'Сделать 3 образца',
  validation: 'Написать 10 мастерским',
  revenue: 'от 3000 ₽ за корпус',
  effortHours: 20,
};

describe('ideas prompts', () => {
  it('carries the profile, the owner’s rules, his taste, what was already proposed, the count and his hours, and asks for JSON', () => {
    const text = ideasPrompt({
      profile: 'Навыки: САПР 4',
      notes: ['не предлагать 1С'],
      liked: ['Корпуса'],
      disliked: [{ title: 'Курсы', note: 'не хочу преподавать' }],
      known: ['Корпуса', 'Курсы'],
      count: 4,
      hoursPerWeek: 10,
    });

    expect(text).toContain('Навыки: САПР 4');
    expect(text).toContain('- не предлагать 1С');
    expect(text).toContain('Ему понравились идеи:\n- Корпуса');
    expect(text).toContain('- Курсы — не хочу преподавать');
    expect(text).toContain('Уже предлагались (не повторяй):');
    expect(text).toContain('Предложи 4 разных идей');
    expect(text).toContain('10 ч в неделю');
    expect(text).toContain('JSON-массив');
  });

  it('adds the market as background when there is one', () => {
    const text = ideasPrompt({
      profile: 'p',
      notes: [],
      liked: [],
      disliked: [],
      known: [],
      count: 3,
      hoursPerWeek: 5,
      market: 'Рынок: TypeScript 50%',
    });

    expect(text).toContain(
      'Что сейчас на рынке (учитывай как фон, не как цель):\nРынок: TypeScript 50%',
    );
  });

  it('leaves out empty sections', () => {
    const text = ideasPrompt({
      profile: 'p',
      notes: [],
      liked: [],
      disliked: [],
      known: [],
      count: 3,
      hoursPerWeek: 5,
    });

    expect(text).not.toContain('правила');
    expect(text).not.toContain('понравились');
    expect(text).not.toContain('на рынке');
  });

  it('develops one idea with the owner’s request', () => {
    const text = developPrompt({
      profile: 'p',
      notes: [],
      idea,
      note: 'только B2B',
      hoursPerWeek: 6,
    });

    expect(text).toContain('Название: Печать корпусов под заказ');
    expect(text).toContain('Что он просит изменить: только B2B');
    expect(text).toContain('первый шаг на 6 ч');
    expect(text).toContain('Одна идея');
  });
});

describe('parseIdeas', () => {
  it('finds the array in the answer, keeps usable entries and cuts to the count', () => {
    const answer = `Вот идеи:\n${JSON.stringify([idea, { title: '', problem: 'x' }, { ...idea, title: 'Вторая', effortHours: '12' }, { ...idea, title: 'Третья' }])}\nУдачи!`;
    const parsed = parseIdeas(answer, 2);

    expect(parsed?.map((i) => i.title)).toEqual([
      'Печать корпусов под заказ',
      'Вторая',
    ]);
    expect(parsed?.[1].effortHours).toBe(12);
  });

  it('drops a nonsense effort and fills missing texts with empty strings', () => {
    expect(
      parseIdeas(
        JSON.stringify([{ title: 't', problem: 'p', effortHours: -5 }]),
        3,
      ),
    ).toEqual([
      {
        title: 't',
        problem: 'p',
        audience: '',
        whyOwner: '',
        firstStep: '',
        validation: '',
        revenue: '',
        effortHours: null,
      },
    ]);
  });

  it('says null when nothing is usable, so the next model is asked', () => {
    expect(parseIdeas('не знаю', 3)).toBeNull();
    expect(parseIdeas('[oops]', 3)).toBeNull();
    expect(parseIdeas('[{"title": "без проблемы"}]', 3)).toBeNull();
  });
});
