import {
  answerOf,
  answerWeight,
  evidenceFromAnswer,
  pickQuestion,
} from './interview-pick';
import { QUESTION_BANK } from './question-bank';
import { findSkill } from './taxonomy';

describe('pickQuestion', () => {
  it('asks about a skill nothing is known of before one the profile is sure about', () => {
    const picked = pickQuestion({
      asked: new Set(),
      confidence: new Map(
        QUESTION_BANK.map((t) => [t.skillId, 0.5] as const).filter(
          ([id]) => id !== 'sales.negotiation',
        ),
      ),
    });

    expect(picked?.skillId).toBe('sales.negotiation');
  });

  it('never asks a template again, and says null when the bank is used up', () => {
    const asked = new Set(QUESTION_BANK.map((t) => t.id));

    expect(pickQuestion({ asked, confidence: new Map() })).toBeNull();

    asked.delete('ind-eco-2');

    expect(pickQuestion({ asked, confidence: new Map() })?.id).toBe(
      'ind-eco-2',
    );
  });

  it('avoids the dimension asked last when the others are as unknown', () => {
    const picked = pickQuestion({
      asked: new Set(),
      confidence: new Map(),
      lastDimension: 'technical',
    });

    expect(findSkill(picked!.skillId)?.dimension).not.toBe('technical');
  });

  it('is the same on every run (ties go by the bank’s order)', () => {
    const a = pickQuestion({ asked: new Set(), confidence: new Map() });
    const b = pickQuestion({ asked: new Set(), confidence: new Map() });

    expect(a?.id).toBe(b?.id);
    expect(a?.id).toBe(QUESTION_BANK[0].id);
  });

  it('puts a dimension’s second question behind another dimension’s unknown skill, not behind a known one', () => {
    const picked = pickQuestion({
      asked: new Set(['tech-backend-1']),
      confidence: new Map([['technical.backend', 0.5]]),
      lastDimension: 'technical',
    });

    expect(picked?.skillId).not.toBe('technical.backend');
  });
});

describe('pickQuestion with the forecast’s needs', () => {
  it('asks first about the skill the best directions need and the profile has no data on', () => {
    const plain = pickQuestion({ asked: new Set(), confidence: new Map() });
    const needed = pickQuestion({
      asked: new Set(),
      confidence: new Map(),
      importance: new Map([['industry.economics', 1]]),
    });

    expect(needed?.skillId).toBe('industry.economics');
    expect(plain?.skillId).not.toBe('industry.economics');
  });

  it('does not let need outweigh a skill the profile is already sure about', () => {
    const picked = pickQuestion({
      asked: new Set(),
      confidence: new Map([['industry.economics', 1]]),
      importance: new Map([['industry.economics', 1]]),
    });

    expect(picked?.skillId).not.toBe('industry.economics');
  });
});

describe('answers as evidence', () => {
  it('weighs a one-liner little, a story more, and figures most', () => {
    expect(answerWeight('да')).toBe(0.2);
    expect(answerWeight('я '.repeat(60))).toBe(0.4);
    expect(answerWeight('я '.repeat(150))).toBe(0.6);
    expect(answerWeight('3 сделки, 120 тысяч, цикл 40 дней')).toBe(0.4);
    expect(answerWeight('я '.repeat(150) + ' 5 клиентов 30 дней')).toBe(0.8);
  });

  it('turns an answer into a row keyed by the question, keeping both texts together', () => {
    const at = new Date('2026-12-18T10:00:00Z');
    const item = evidenceFromAnswer(
      { id: 7, skillId: 'sales.pipeline', text: 'Сколько сделок?' },
      '  Три   сделки,\nпо 100 тысяч  ',
      at,
    );

    expect(item).toMatchObject({
      ref: 'q7',
      skillId: 'sales.pipeline',
      observedAt: at,
    });
    expect(item.text).toBe(
      'Вопрос: Сколько сделок? | Ответ: Три сделки, по 100 тысяч',
    );
    expect(item.hash).toHaveLength(64);
    expect(
      evidenceFromAnswer({ id: 7, skillId: 'x', text: 'q' }, 'другой ответ', at)
        .hash,
    ).not.toBe(item.hash);
  });

  it('gets the answer back out of the text, cut for a model', () => {
    expect(answerOf('Вопрос: a | Ответ: hello')).toBe('hello');
    expect(answerOf('Вопрос: a | Ответ: ' + 'x'.repeat(900))).toHaveLength(600);
    expect(answerOf('no marker')).toBe('');
  });
});
