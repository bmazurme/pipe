import { learnTaste } from '../habr/habr-learn';
import {
  type Candidate,
  pickItems,
  seenKey,
  targetSkills,
} from './sprint-pick';

const line = (over: Record<string, unknown>) => ({
  horizon: 1,
  rank: 1,
  directionName: 'DevOps',
  gaps: [] as Array<{ skillId: string; have: number; need: number }>,
  ...over,
});
const cand = (ref: string, over: Partial<Candidate> = {}): Candidate => ({
  source: 'habr',
  kind: 'article',
  ref,
  title: `t${ref}`,
  url: `u${ref}`,
  tags: [],
  author: null,
  relevance: 1,
  minutes: 20,
  ...over,
});
const noTaste = learnTaste([]);

describe('targetSkills', () => {
  it('ranks gaps by shortfall, nearer horizon and better direction first', () => {
    const targets = targetSkills(
      [
        line({ gaps: [{ skillId: 'technical.infra', have: 2, need: 4 }] }),
        line({
          horizon: 3,
          gaps: [{ skillId: 'technical.security', have: 1, need: 4 }],
        }),
        line({
          rank: 2,
          directionName: 'SRE',
          gaps: [{ skillId: 'technical.infra', have: 2, need: 4 }],
        }),
      ],
      [],
      5,
    );

    // infra: 1*1*2 + 1*0.5*2 = 3; security: 0.6*1*3 = 1.8
    expect(targets.map((t) => t.skillId)).toEqual([
      'technical.infra',
      'technical.security',
    ]);
    expect(targets[0].directions).toEqual(['DevOps', 'SRE']);
    expect(targets[0].have).toBe(2);
    expect(targets[0].need).toBe(4);
  });

  it('ignores directions below rank 2 and skills outside the taxonomy', () => {
    const targets = targetSkills(
      [
        line({
          rank: 3,
          gaps: [{ skillId: 'technical.infra', have: 0, need: 4 }],
        }),
        line({ gaps: [{ skillId: 'nope.skill', have: 0, need: 4 }] }),
      ],
      [],
      5,
    );

    expect(targets).toEqual([]);
  });

  it('falls back to the weakest measured skills when the forecast has no gaps', () => {
    const targets = targetSkills(
      [],
      [
        { skillId: 'technical.backend', level: 4, confidence: 0.5 },
        { skillId: 'technical.infra', level: 1, confidence: 0.4 },
        { skillId: 'technical.data', level: 2, confidence: 0.4 },
        { skillId: 'technical.ai', level: 1, confidence: 0 },
      ],
      3,
    );

    expect(targets.map((t) => t.skillId)).toEqual([
      'technical.infra',
      'technical.data',
    ]);
    expect(targets[0].need).toBeNull();
  });

  it('returns at most n', () => {
    const gaps = [
      'technical.infra',
      'technical.security',
      'technical.data',
    ].map((skillId) => ({
      skillId,
      have: 1,
      need: 4,
    }));

    expect(targetSkills([line({ gaps })], [], 2)).toHaveLength(2);
  });
});

describe('pickItems', () => {
  const targets = [
    { skillId: 'a', score: 3, have: 1, need: 4, directions: [] },
    { skillId: 'b', score: 2, have: 1, need: 4, directions: [] },
  ];

  it('picks the best unseen candidate per skill and never the same material twice', () => {
    const pool = new Map([
      ['a', [cand('1', { relevance: 2 }), cand('2', { relevance: 1 })]],
      ['b', [cand('1', { relevance: 3 }), cand('3', { relevance: 1 })]],
    ]);
    const picked = pickItems(targets, pool, noTaste, new Set());

    expect(picked.map((p) => [p.target.skillId, p.candidate.ref])).toEqual([
      ['a', '1'],
      ['b', '3'],
    ]);
  });

  it('skips what was offered in an earlier sprint', () => {
    const pool = new Map([['a', [cand('1', { relevance: 3 }), cand('2')]]]);
    const picked = pickItems(
      targets,
      pool,
      noTaste,
      new Set([seenKey('habr', '1')]),
    );

    expect(picked[0].candidate.ref).toBe('2');
  });

  it('gives the second source a small edge so both sources of the pool are heard', () => {
    const pool = new Map([
      ['a', [cand('1', { relevance: 2 })]],
      [
        'b',
        [
          cand('2', { relevance: 1.2 }),
          cand('x/y', { source: 'github', kind: 'repo', relevance: 1.1 }),
        ],
      ],
    ]);
    const picked = pickItems(targets, pool, noTaste, new Set());

    expect(picked[1].candidate.source).toBe('github');
  });

  it('lets 👍/👎 on earlier items move the choice', () => {
    const taste = learnTaste([
      { title: 'x', tags: ['kubernetes'], author: null, feedback: 1 },
      { title: 'y', tags: ['kubernetes'], author: null, feedback: 1 },
      { title: 'z', tags: ['seo'], author: null, feedback: -1 },
    ]);
    const pool = new Map([
      [
        'a',
        [
          cand('1', { relevance: 1.2, tags: ['seo'] }),
          cand('2', { relevance: 1, tags: ['kubernetes'] }),
        ],
      ],
    ]);

    expect(pickItems(targets, pool, taste, new Set())[0].candidate.ref).toBe(
      '2',
    );
  });

  it('leaves a skill without material out', () => {
    expect(pickItems(targets, new Map(), noTaste, new Set())).toEqual([]);
  });
});
