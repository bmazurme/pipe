import { createHash } from 'node:crypto';

import { QUESTION_BANK, type QuestionTemplate } from './question-bank';
import { importanceBoost } from './question-reason';
import { type Dimension, findSkill } from './taxonomy';

// Which question is next: the skill the profile is least sure about, from a dimension other than the one asked last (so that an evening of sales questions is
// not followed by another), and a question never asked before. A skill the best directions of the forecast need and the profile has no data on goes first.

export interface PickInput {
  /** Template ids already asked (answered or skipped): never asked again. */
  asked: ReadonlySet<string>;
  /** Confidence 0..1 per skill id that has a row in the profile; a skill with none is entirely unknown (0). */
  confidence: ReadonlyMap<string, number>;
  /** The dimension of the question asked most recently. */
  lastDimension?: Dimension;
  /** 0..1 per skill the best directions need and the profile lacks (question-reason.ts): such a skill is asked about first. */
  importance?: ReadonlyMap<string, number>;
}

const SAME_DIMENSION_PENALTY = 0.25;

export function pickQuestion(input: PickInput): QuestionTemplate | null {
  let best: { template: QuestionTemplate; score: number } | null = null;

  for (const template of QUESTION_BANK) {
    if (input.asked.has(template.id)) continue;

    const skill = findSkill(template.skillId);

    if (!skill) continue;

    const unknown = 1 - (input.confidence.get(template.skillId) ?? 0);
    const score =
      unknown +
      importanceBoost(unknown, input.importance?.get(template.skillId) ?? 0) -
      (input.lastDimension === skill.dimension ? SAME_DIMENSION_PENALTY : 0);

    // Ties keep the bank's order, so the choice is the same on every run.
    if (!best || score > best.score) best = { template, score };
  }

  return best?.template ?? null;
}

const MAX_EVIDENCE_TEXT = 700;

/** How strongly an answer speaks for the skill without a model reading it: a one-liner barely, a story with figures best. */
export function answerWeight(answer: string): number {
  const text = answer.trim();
  const length = text.length < 40 ? 0.2 : text.length < 200 ? 0.4 : 0.6;
  const figures = (text.match(/\d+/g) ?? []).length >= 2 ? 0.2 : 0;

  return Math.round(Math.min(0.8, length + figures) * 100) / 100;
}

export interface AnswerEvidence {
  ref: string;
  skillId: string;
  weight: number;
  text: string;
  observedAt: Date;
  hash: string;
}

/** The evidence row an answer becomes. The question and the answer are kept together in the (encrypted) text. */
export function evidenceFromAnswer(
  question: { id: number; skillId: string; text: string },
  answer: string,
  answeredAt: Date,
): AnswerEvidence {
  const clean = answer.replace(/\s+/g, ' ').trim();

  return {
    ref: `q${question.id}`,
    skillId: question.skillId,
    weight: answerWeight(clean),
    text: `Вопрос: ${question.text} | Ответ: ${clean}`.slice(
      0,
      MAX_EVIDENCE_TEXT + 400,
    ),
    observedAt: answeredAt,
    hash: createHash('sha256').update(`${question.id}|${clean}`).digest('hex'),
  };
}

/** The answer text of an interview evidence row (what follows «Ответ: »), trimmed for a model. */
export function answerOf(text: string, max = 600): string {
  const at = text.indexOf(' | Ответ: ');

  return (at === -1 ? '' : text.slice(at + ' | Ответ: '.length)).slice(0, max);
}
