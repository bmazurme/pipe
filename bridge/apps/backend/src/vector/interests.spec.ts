import {
  INTEREST_BONUS,
  interestKeyboard,
  interestText,
  toggleInterest,
} from './interests';
import { rankFor } from './forecast';

describe('interests', () => {
  it('toggles a direction on and off', () => {
    expect(toggleInterest([], 'a')).toEqual(['a']);
    expect(toggleInterest(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('puts two directions in a row and a «Готово» row last, with ids in the button data', () => {
    const keyboard = interestKeyboard([
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
      { id: 'c', name: 'C' },
    ]);

    expect(keyboard).toEqual([
      [
        { text: 'A', callback_data: 'vdr:t:a' },
        { text: 'B', callback_data: 'vdr:t:b' },
      ],
      [{ text: 'C', callback_data: 'vdr:t:c' }],
      [{ text: 'Готово', callback_data: 'vdr:ok' }],
    ]);
  });

  it('says what is marked now, and promises not to bend the skills to it', () => {
    const names = new Map([['a', 'Альфа']]);

    expect(interestText(['a'], names)).toContain('Сейчас отмечено: Альфа.');
    expect(interestText([], names)).toContain('Сейчас ничего не отмечено.');
    expect(interestText([], names)).toContain(
      'подгонять под них оценку навыков я не буду',
    );
  });

  it('lifts a marked direction a little in the ranking, never past what fit and demand say by much', () => {
    const directions = [
      {
        id: 'a',
        name: 'A',
        about: '',
        requires: { s: 4 },
        githubTopics: [],
        habrWords: [],
      },
      {
        id: 'b',
        name: 'B',
        about: '',
        requires: { s: 2 },
        githubTopics: [],
        habrWords: [],
      },
    ];
    const profile = new Map([['s', { level: 2, confidence: 0.5 }]]);
    const plain = rankFor(directions, profile, new Map(), 1);
    const liked = rankFor(directions, profile, new Map(), 1, new Set(['a']));

    // B fits fully (2 of 2), A half (2 of 4): without interest B leads by 0.4 (at w = 0.2: 0.8 · 0.5 gap = 0.4), and 0.08 does not turn that over.
    expect(plain[0].direction.id).toBe('b');
    expect(liked[0].direction.id).toBe('b');
    expect(liked.find((r) => r.direction.id === 'a')!.score).toBeCloseTo(
      plain.find((r) => r.direction.id === 'a')!.score + INTEREST_BONUS,
    );
  });
});
