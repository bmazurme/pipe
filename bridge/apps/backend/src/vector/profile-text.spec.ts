import { diffText, profileText } from './profile-text';

const row = (skillId: string, level: number, over = {}) => ({
  skillId,
  level,
  confidence: 0.4,
  evidenceCount: 3,
  method: 'counters',
  note: null,
  ...over,
});

describe('profileText', () => {
  it('shows the skills with data by dimension, and says honestly where there is none', () => {
    const text = profileText(
      [row('technical.backend', 3, { note: 'много проектов' })],
      ['github:me'],
    );

    expect(text).toContain('Серверная разработка — самостоятельно');
    expect(text).toContain('▰▰▰▱▱');
    expect(text).toContain('ориентировочно');
    expect(text).toContain('много проектов');
    expect(text).toContain('Продажи\n— пока нет ответов');
    expect(text).toContain('Источники: github:me.');
  });

  it('asks for an account when there is no technical data at all', () => {
    expect(profileText([], [])).toContain('/vector_github');
  });
});

describe('diffText', () => {
  it('names new skills and moves, and nothing when nothing changed', () => {
    const nameOf = (id: string) => id.toUpperCase();

    expect(
      diffText(
        [{ id: 'a', level: 2, confidence: 0.3 }],
        [
          { id: 'a', level: 3, confidence: 0.3 },
          { id: 'b', level: 1, confidence: 0.2 },
        ],
        nameOf,
      ),
    ).toEqual(['↑ A: 2 → 3', '+ B: 1']);
    expect(
      diffText(
        [{ id: 'a', level: 2, confidence: 0.3 }],
        [{ id: 'a', level: 2, confidence: 0.9 }],
        nameOf,
      ),
    ).toEqual([]);
  });
});
