import { affinity, learnTaste, strongest } from './habr-learn';

const vote = (feedback: number, over: Record<string, unknown> = {}) => ({
  title: 'Статья',
  tags: ['Docker', 'devops'],
  author: 'ivan',
  feedback,
  ...over,
});

describe('learnTaste', () => {
  it('counts votes per tag and author, ignoring case, and keeps the newest titles first', () => {
    const taste = learnTaste([
      vote(1, { title: 'новая' }),
      vote(1, { title: 'старая', tags: ['DOCKER'], author: 'Ivan' }),
      vote(-1, { title: 'плохая', tags: ['php'], author: 'petr' }),
    ]);

    expect(taste.likes).toBe(2);
    expect(taste.dislikes).toBe(1);
    expect(taste.weights.get('tag:docker')).toBe(2);
    expect(taste.weights.get('author:ivan')).toBe(2);
    expect(taste.weights.get('tag:php')).toBe(-1);
    expect(taste.liked).toEqual(['новая', 'старая']);
    expect(taste.disliked).toEqual(['плохая']);
  });

  it('caps a weight at ±3, drops keys that cancel out, and ignores a zero vote', () => {
    const taste = learnTaste([
      ...Array.from({ length: 6 }, () =>
        vote(1, { tags: ['a'], author: null }),
      ),
      vote(1, { tags: ['b'], author: null }),
      vote(-1, { tags: ['b'], author: null }),
      vote(0, { tags: ['c'], author: null }),
    ]);

    expect(taste.weights.get('tag:a')).toBe(3);
    expect(taste.weights.has('tag:b')).toBe(false);
    expect(taste.weights.has('tag:c')).toBe(false);
    expect(taste.likes).toBe(7);
  });

  it('shows at most eight titles of each kind, cut short', () => {
    const taste = learnTaste(
      Array.from({ length: 12 }, () => vote(1, { title: 'я'.repeat(300) })),
    );

    expect(taste.liked).toHaveLength(8);
    expect(taste.liked[0]).toHaveLength(110);
  });
});

describe('affinity', () => {
  const taste = learnTaste([
    vote(1),
    vote(1),
    vote(-1, { tags: ['php'], author: 'petr' }),
  ]);

  it('is 0 without votes, and for an article that shares nothing with them', () => {
    expect(affinity(vote(1), learnTaste([]))).toBe(0);
    expect(affinity({ tags: ['rust'], author: 'x' }, taste)).toBe(0);
  });

  it('adds half a point per liked tag and three quarters for the author, per net vote', () => {
    expect(affinity({ tags: ['docker'], author: null }, taste)).toBe(1);
    expect(affinity({ tags: ['docker'], author: 'ivan' }, taste)).toBe(2.5);
    expect(affinity({ tags: ['php'], author: 'petr' }, taste)).toBe(-1.25);
  });

  it('never moves a score by more than 3', () => {
    const big = learnTaste(
      Array.from({ length: 5 }, () =>
        vote(1, { tags: ['a', 'b', 'c', 'd'], author: 'ivan' }),
      ),
    );

    expect(affinity({ tags: ['a', 'b', 'c', 'd'], author: 'ivan' }, big)).toBe(
      3,
    );
  });
});

describe('strongest', () => {
  it('names the tags and authors the owner likes and dislikes, strongest first', () => {
    const { liked, disliked } = strongest(
      learnTaste([
        vote(1),
        vote(1),
        vote(-1, { tags: ['php'], author: 'petr' }),
      ]),
    );

    expect(liked[0]).toMatch(/^[#@].* \(\+2\)$/);
    expect(disliked).toEqual(['@petr (-1)', '#php (-1)']);
  });
});
