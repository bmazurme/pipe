import { QUESTION_BANK, templateById } from './question-bank';
import { DIMENSIONS, SKILLS, findSkill } from './taxonomy';

describe('question bank', () => {
  it('has unique ids and only skills that exist', () => {
    const ids = QUESTION_BANK.map((template) => template.id);

    expect(new Set(ids).size).toBe(ids.length);

    for (const template of QUESTION_BANK) {
      expect(findSkill(template.skillId)).toBeDefined();
      expect(template.id).toMatch(/^[a-z]+-[a-z]+-\d$/);
    }
  });

  it('asks every skill of every dimension from two sides, and fits a Telegram message with its header', () => {
    for (const skill of SKILLS) {
      expect(
        QUESTION_BANK.filter((t) => t.skillId === skill.id).length,
      ).toBeGreaterThanOrEqual(2);
    }

    for (const dimension of DIMENSIONS) {
      expect(
        QUESTION_BANK.some(
          (t) => findSkill(t.skillId)?.dimension === dimension,
        ),
      ).toBe(true);
    }

    for (const template of QUESTION_BANK) {
      expect(template.text.length).toBeGreaterThan(40);
      expect(template.text.length).toBeLessThan(400);
      expect(template.text.endsWith('?') || template.text.endsWith('.')).toBe(
        true,
      );
    }
  });

  it('finds a template by id', () => {
    expect(templateById('sal-pipe-1')?.skillId).toBe('sales.pipeline');
    expect(templateById('nope')).toBeUndefined();
  });
});
