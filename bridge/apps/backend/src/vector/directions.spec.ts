import { DIRECTIONS, findDirection } from './directions';
import { SKILLS } from './taxonomy';

describe('directions catalog', () => {
  it('has unique ids and every required skill exists in the taxonomy', () => {
    const ids = DIRECTIONS.map((direction) => direction.id);

    expect(new Set(ids).size).toBe(ids.length);

    const known = new Set(SKILLS.map((skill) => skill.id));

    for (const direction of DIRECTIONS) {
      for (const [skill, need] of Object.entries(direction.requires)) {
        expect(known.has(skill)).toBe(true);
        expect(need).toBeGreaterThanOrEqual(1);
        expect(need).toBeLessThanOrEqual(5);
      }
    }
  });

  it('gives every direction words for both demand sources (a pool of two)', () => {
    for (const direction of DIRECTIONS) {
      expect(direction.githubTopics.length).toBeGreaterThan(0);
      expect(direction.habrWords.length).toBeGreaterThan(0);
      expect(Object.keys(direction.requires).length).toBeGreaterThanOrEqual(5);
    }
  });

  it('finds a direction by id', () => {
    expect(findDirection('devops-sre')?.name).toContain('DevOps');
    expect(findDirection('nope')).toBeUndefined();
  });
});
