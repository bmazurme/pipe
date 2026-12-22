import { JobModel } from './entities/job.entity';
import {
  REVIEW_DEFAULT_ROUNDS,
  REVIEW_MAX_ROUNDS,
  reviewRoundsOf,
  whyReviewerUnusable,
} from './review-model';

describe('reviewRoundsOf', () => {
  it('defaults to one redo, keeps 0 (a verdict only), and caps at the most', () => {
    expect(reviewRoundsOf(null)).toBe(REVIEW_DEFAULT_ROUNDS);
    expect(reviewRoundsOf(undefined)).toBe(REVIEW_DEFAULT_ROUNDS);
    expect(reviewRoundsOf(0)).toBe(0);
    expect(reviewRoundsOf(2)).toBe(2);
    expect(reviewRoundsOf(50)).toBe(REVIEW_MAX_ROUNDS);
    expect(reviewRoundsOf(-3)).toBe(0);
  });
});

describe('whyReviewerUnusable', () => {
  it('accepts another model', () => {
    expect(
      whyReviewerUnusable(
        { model: JobModel.Sonnet },
        { model: JobModel.Deepseek },
      ),
    ).toBeNull();
    expect(
      whyReviewerUnusable({ model: JobModel.Gpt }, { model: JobModel.Opus }),
    ).toBeNull();
  });

  it('refuses the same model, Codex, and a custom reviewer without a key', () => {
    expect(
      whyReviewerUnusable(
        { model: JobModel.Deepseek },
        { model: JobModel.Deepseek },
      ),
    ).toMatch(/другая модель/);
    expect(
      whyReviewerUnusable(
        { model: JobModel.Sonnet },
        { model: JobModel.Codex },
      ),
    ).toMatch(/Codex/);
    // «gpt» runs through Codex, so its sign-in cannot be shared by two runs either
    expect(
      whyReviewerUnusable({ model: JobModel.Sonnet }, { model: JobModel.Gpt }),
    ).toMatch(/Codex/);
    expect(
      whyReviewerUnusable({ model: JobModel.Gpt }, { model: JobModel.Custom }),
    ).toMatch(/ключ/);
  });

  it('tells two custom servers apart by their keys', () => {
    expect(
      whyReviewerUnusable(
        { model: JobModel.Custom, providerCredentialId: 1 },
        { model: JobModel.Custom, providerCredentialId: 2 },
      ),
    ).toBeNull();
    expect(
      whyReviewerUnusable(
        { model: JobModel.Custom, providerCredentialId: 1 },
        { model: JobModel.Custom, providerCredentialId: 1 },
      ),
    ).toMatch(/другая модель/);
  });
});
