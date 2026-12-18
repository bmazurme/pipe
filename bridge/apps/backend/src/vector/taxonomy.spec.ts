import {
  DIMENSIONS,
  DIMENSION_TITLES,
  SKILLS,
  findSkill,
  skillsOf,
} from './taxonomy';

describe('Vector taxonomy', () => {
  it('has stable, unique ids named after their dimension', () => {
    const ids = SKILLS.map((skill) => skill.id);

    expect(new Set(ids).size).toBe(ids.length);

    for (const skill of SKILLS) {
      expect(skill.id.startsWith(`${skill.dimension}.`)).toBe(true);
      expect(skill.id).toMatch(/^[a-z]+\.[a-z-]+$/);
      expect(skill.name.length).toBeGreaterThan(0);
      expect(skill.about.length).toBeGreaterThan(10);
    }
  });

  it('covers every one of the four dimensions with a title and enough skills to tell levels apart', () => {
    expect([...DIMENSIONS]).toEqual([
      'technical',
      'analytical',
      'sales',
      'industry',
    ]);

    for (const dimension of DIMENSIONS) {
      expect(DIMENSION_TITLES[dimension]).toBeTruthy();
      expect(skillsOf(dimension).length).toBeGreaterThanOrEqual(5);
    }
  });

  it('finds a skill by id and answers undefined for an unknown one', () => {
    expect(findSkill('sales.discovery')?.dimension).toBe('sales');
    expect(findSkill('sales.nothing')).toBeUndefined();
  });
});
