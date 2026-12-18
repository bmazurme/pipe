import type { Direction } from './directions';
import { rankFor } from './forecast';

const directions: Direction[] = [
  {
    id: 'b',
    name: 'B',
    about: '',
    requires: { s: 4 },
    githubTopics: [],
    habrWords: [],
  },
  {
    id: 'a',
    name: 'A',
    about: '',
    requires: { s: 4 },
    githubTopics: [],
    habrWords: [],
  },
  {
    id: 'c',
    name: 'C',
    about: '',
    requires: { t: 4 },
    githubTopics: [],
    habrWords: [],
  },
];
const profile = new Map([['s', { level: 4, confidence: 0.6 }]]);

describe('rankFor', () => {
  it('ranks by score and breaks ties by id, so a rerun gives the same list', () => {
    const ranked = rankFor(directions, profile, new Map(), 1);

    expect(ranked.map((entry) => entry.direction.id)).toEqual(['a', 'b', 'c']);
    expect(ranked.map((entry) => entry.rank)).toEqual([1, 2, 3]);
  });

  it('lets the market move a direction up at a long horizon', () => {
    const demand = new Map([
      ['c', { demand: 1, momentum: null, sources: ['s'] }],
      ['a', { demand: 0, momentum: null, sources: ['s'] }],
      ['b', { demand: 0, momentum: null, sources: ['s'] }],
    ]);

    expect(rankFor(directions, profile, demand, 1)[0].direction.id).toBe('a');
    expect(rankFor(directions, profile, demand, 3)[0].direction.id).toBe('c');
  });
});
