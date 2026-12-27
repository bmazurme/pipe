import { profileText } from './profile-text';

const profile = {
  updatedAt: new Date('2026-12-20T00:00:00Z'),
  skills: [
    {
      name: 'Клиентская разработка',
      area: 'Техническая компетенция',
      level: 3,
      confidence: 0.4,
    },
    {
      name: 'Железо и САПР',
      area: 'Техническая компетенция',
      level: 4,
      confidence: 0.5,
    },
  ],
  directions: [
    {
      horizonYears: 1,
      name: 'IoT / embedded',
      fit: 0.62,
      demand: 0.4,
      momentum: 0.1,
    },
    {
      horizonYears: 2,
      name: 'Технический основатель',
      fit: 0.5,
      demand: null,
      momentum: null,
    },
  ],
};

describe('profileText', () => {
  it('lists the skills strongest first, the directions, the owner’s words, the hours and the assets', () => {
    const text = profileText({
      source: { name: 'Vector', profile },
      ownText: 'Инженер, 17 лет в САПР',
      hoursPerWeek: 10,
      assets: [
        {
          name: 'Proto 450',
          kind: 'product',
          description: '3D-принтер',
          url: 'https://proto450.ntlstl.dev',
        },
      ],
    });

    expect(text).toContain(
      'Навыки (источник: Vector, обновлено 2026-12-20; уровень 0–5):',
    );
    expect(text.indexOf('Железо и САПР')).toBeLessThan(
      text.indexOf('Клиентская разработка'),
    );
    expect(text).toContain(
      '- Железо и САПР (Техническая компетенция): 4, уверенность 50%',
    );
    expect(text).toContain(
      '- через 1 г.: IoT / embedded — соответствие 62%, спрос 40%, тренд +10%',
    );
    expect(text).toContain(
      '- через 2 г.: Технический основатель — соответствие 50%, спрос не измерен',
    );
    expect(text).toContain('Инженер, 17 лет в САПР');
    expect(text).toContain('Время на новое: 10 ч в неделю.');
    expect(text).toContain(
      '- Proto 450 (продукт): 3D-принтер [https://proto450.ntlstl.dev]',
    );
  });

  it('says plainly that no source answered, and that the owner’s part is empty, instead of inventing a profile', () => {
    const text = profileText({
      source: null,
      ownText: '  ',
      hoursPerWeek: 4,
      assets: [],
    });

    expect(text).toContain(
      'Навыки: источник профиля не ответил или профиля ещё нет.',
    );
    expect(text).toContain('(не заполнено)');
    expect(text).not.toContain('Что уже есть');
  });
});
