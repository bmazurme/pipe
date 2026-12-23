import { Job } from './entities/job.entity';
import { isTransientFailure } from './infra-failure';

// How many spare models one job may name.
export const MAX_FALLBACK_MODELS = 3;

// What a provider prints when it refuses the run or has nothing left to give: a rejected or disabled key, no credit, a plan or rate limit, or an
// HTTP 401/402/403/429 from an OpenAI-compatible server. Deliberately narrow — the tail of the model's own output is in the message too, so a bare
// «limit» or «401» does not count, only the shapes the CLIs and our own runners print.
const PROVIDER_REFUSED =
  /Failed to authenticate|has disabled Claude subscription access|invalid x-api-key|insufficient_quota|credit_balance_exhausted|credit balance is too low|usage[ _]limit|hit your (?:usage )?limit|limit reached|rate[ _]limit|API error \((?:401|402|403|429)\)|API Error:\s*(?:401|402|403|429)\b/i;

// The one place that decides whether a failed job was lost to its provider (and a spare model may help) rather than to the task or to
// our own infrastructure: the provider refused or ran out, or kept having a bad moment after the automatic retry (which went first).
export function isProviderUnavailable(job: Pick<Job, 'errorMessage'>): boolean {
  const message = job.errorMessage ?? '';

  return PROVIDER_REFUSED.test(message) || isTransientFailure(job);
}

// Why a chain of spare models cannot be used with this main model (a job's or a chat's: model names are plain strings) — null when it can. Only named models: «custom» needs a key of its own
// that a chain has no place for, and the same model twice (or the main one again) would only repeat the failure.
export function whyFallbackChainInvalid(
  model: string,
  chain: readonly string[],
): string | null {
  if (chain.length > MAX_FALLBACK_MODELS) {
    return `At most ${MAX_FALLBACK_MODELS} spare models`;
  }

  if (chain.includes('custom')) {
    return 'A custom server cannot be a spare model — it needs a key of its own';
  }

  if (chain.includes(model) || new Set(chain).size !== chain.length) {
    return 'A spare model must differ from the main one and from the other spare models';
  }

  return null;
}
