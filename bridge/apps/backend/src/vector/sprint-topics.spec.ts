import { SKILL_TOPICS, topicsOf } from './sprint-topics';
import { SKILLS } from './taxonomy';

describe('sprint topics', () => {
  it('has words for both sources of the pool for every skill of the taxonomy', () => {
    for (const skill of SKILLS) {
      const topics = SKILL_TOPICS[skill.id];

      expect(topics?.habr.length).toBeGreaterThan(0);
      expect(topics?.github.length).toBeGreaterThan(0);
    }
  });

  it('names no skill that is not in the taxonomy and no LIKE metacharacters', () => {
    const known = new Set(SKILLS.map((skill) => skill.id));

    for (const [id, topics] of Object.entries(SKILL_TOPICS)) {
      expect(known.has(id)).toBe(true);
      expect([...topics.habr, ...topics.github].join('')).not.toMatch(/[%_\\]/);
    }
  });

  it('answers with empty lists for an unknown skill', () => {
    expect(topicsOf('nope')).toEqual({ habr: [], github: [] });
  });
});
