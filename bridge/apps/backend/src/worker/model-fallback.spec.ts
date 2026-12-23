import { JobModel } from './entities/job.entity';
import {
  MAX_FALLBACK_MODELS,
  isProviderUnavailable,
  whyFallbackChainInvalid,
} from './model-fallback';

describe('isProviderUnavailable', () => {
  const failed = (errorMessage: string | null) => ({ errorMessage });

  it.each([
    'Failed to authenticate. API Error: 401 Invalid authentication credentials',
    'Claude AI usage limit reached|1700000000',
    "You've hit your usage limit. Try again later",
    'gpt-4o API error (429): {"error":{"code":"insufficient_quota"}}',
    'deepseek API error (402): Insufficient Balance',
    'API Error: 403 Request not allowed',
    'Your credit balance is too low to access the Anthropic API',
    'credit_balance_exhausted',
    'Your organization has disabled Claude subscription access',
    'invalid x-api-key',
  ])('treats «%s» as the provider being unavailable', (message) => {
    expect(isProviderUnavailable(failed(message))).toBe(true);
  });

  it('treats a provider that is still down (5xx) as unavailable', () => {
    expect(
      isProviderUnavailable(
        failed('API Error: 529 {"type":"overloaded_error"}'),
      ),
    ).toBe(true);
  });

  it.each([
    null,
    '',
    'Tests failed: 3 of 10',
    'The task is about a 401 status page and a rate of change',
    'Worker was restarted or lost while this job was running — the run did not finish',
  ])('does not treat «%s» as a provider failure', (message) => {
    expect(isProviderUnavailable(failed(message))).toBe(false);
  });
});

describe('whyFallbackChainInvalid', () => {
  it('accepts a short chain of other named models', () => {
    expect(
      whyFallbackChainInvalid(JobModel.Opus, [
        JobModel.Sonnet,
        JobModel.Deepseek,
      ]),
    ).toBeNull();
  });

  it('accepts an empty chain', () => {
    expect(whyFallbackChainInvalid(JobModel.Opus, [])).toBeNull();
  });

  it('refuses a chain longer than the limit', () => {
    const chain = [
      JobModel.Sonnet,
      JobModel.Haiku,
      JobModel.Deepseek,
      JobModel.Qwen,
    ];

    expect(chain.length).toBeGreaterThan(MAX_FALLBACK_MODELS);
    expect(whyFallbackChainInvalid(JobModel.Opus, chain)).toMatch(/At most/);
  });

  it('refuses a custom server', () => {
    expect(whyFallbackChainInvalid(JobModel.Opus, [JobModel.Custom])).toMatch(
      /custom/,
    );
  });

  it('refuses the main model and repeats', () => {
    expect(
      whyFallbackChainInvalid(JobModel.Opus, [JobModel.Opus]),
    ).not.toBeNull();
    expect(
      whyFallbackChainInvalid(JobModel.Opus, [JobModel.Qwen, JobModel.Qwen]),
    ).not.toBeNull();
  });
});
