import { describe, expect, it } from 'vitest';

import { describeReview } from './reviewLabels';

describe('describeReview', () => {
  it('says the check is still to come before the worker reports one', () => {
    expect(describeReview({ reviewModel: 'deepseek', reviewState: null, reviewRounds: null, reviewMaxRounds: 1 })).toBe('DeepSeek — проверит после выполнения');
  });

  it('says what the check came to, with the number of redos', () => {
    expect(describeReview({ reviewModel: 'opus', reviewState: 'passed', reviewRounds: 0, reviewMaxRounds: 1 })).toBe('Claude Opus — замечаний нет');
    expect(describeReview({ reviewModel: 'opus', reviewState: 'unresolved', reviewRounds: 2, reviewMaxRounds: 2 })).toBe('Claude Opus — замечания остались, переделок: 2');
    expect(describeReview({ reviewModel: 'gpt', reviewState: 'unavailable', reviewRounds: 0, reviewMaxRounds: 1 })).toBe('GPT — проверить не удалось');
  });
});
