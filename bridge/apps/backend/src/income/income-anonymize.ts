// Everything the Income module sends to a model goes through here first (the owner's rule, INCOME-PLAN.md §1): the module's own dictionary replaces
// each real `term` with its `placeholder`, and a model's answer gets the real words back.
//
// The matching is the same as @pipe/protocol's dictionary (a term counts only as a whole word, for any script: \p{L}/\p{N} lookarounds, longest term
// first) with one deliberate difference: it ignores case. Purge's dictionary is applied to files the owner wrote once; here the text comes from job
// boards and models, and «Bmazurme», «BMAZURME» and «bmazurme» are the same person.
//
// A term the substitution did not reach — glued to another word («bmazurme_repo»), or inside a URL path — is caught by `leaksIn`, which looks for it
// ANYWHERE in the text: `toLlm` then refuses to hand the text over rather than send it half-anonymised.

export interface DictionaryTerm {
  term: string;
  placeholder: string;
}

export interface AnonymizePreview {
  /** The text as a model would see it. */
  text: string;
  /** How many words were replaced. */
  replaced: number;
  /** Terms still in the text after the substitution (masked, see `maskTerm`): non-empty = it would not be sent. */
  leaks: string[];
}

export class NotAnonymizedError extends Error {
  constructor(readonly leaks: string[]) {
    super(
      `Текст не обезличен: в нём остались слова из словаря (${leaks.join(', ')}) — добавьте написание, в котором они встречаются, или уберите их из текста`,
    );
    this.name = 'NotAnonymizedError';
  }
}

export interface Anonymizer {
  /** The text for a model; throws NotAnonymizedError when a term would remain. */
  toLlm(text: string): string;
  /** A model's answer with the real words put back. */
  fromLlm(text: string): string;
  /** What `toLlm` would send and what it would refuse — for the page's check, never throws. */
  preview(text: string): AnonymizePreview;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const lower = (value: string) => value.toLocaleLowerCase('ru-RU');

// A whole-word, case-insensitive substitution over `map` (keys already lower-case). Longest first, so «ntlstl.dev» wins over «ntlstl».
function compile(
  map: Map<string, string>,
): (text: string) => { result: string; count: number } {
  const keys = [...map.keys()]
    .filter((key) => key.length > 0)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);

  if (keys.length === 0) return (text) => ({ result: text, count: 0 });

  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])(${keys.join('|')})(?![\\p{L}\\p{N}_])`,
    'giu',
  );

  return (text) => {
    let count = 0;
    const result = text.replace(pattern, (match) => {
      count += 1;
      return map.get(lower(match)) ?? match;
    });

    return { result, count };
  };
}

// «bmazurme» → «b…e (8)»: enough for the owner to recognise the word on the page, not enough to repeat it in a log.
export function maskTerm(term: string): string {
  const chars = [...term];

  if (chars.length <= 2) return `${'…'} (${chars.length})`;

  return `${chars[0]}…${chars[chars.length - 1]} (${chars.length})`;
}

export function compileAnonymizer(terms: DictionaryTerm[]): Anonymizer {
  const forward = new Map<string, string>();
  const backward = new Map<string, string>();

  for (const { term, placeholder } of terms) {
    const key = lower(term.trim());

    if (key && !forward.has(key)) forward.set(key, placeholder);
    if (placeholder && !backward.has(lower(placeholder))) {
      backward.set(lower(placeholder), term.trim());
    }
  }

  const anonymize = compile(forward);
  const restore = compile(backward);
  const placeholders = [...backward.keys()];

  const leaksIn = (text: string): string[] => {
    // The placeholders themselves are not leaks, even when a term happens to be part of one.
    let rest = lower(text);

    for (const placeholder of placeholders) {
      rest = rest.split(placeholder).join(' ');
    }

    return [...new Set(terms.map((t) => t.term.trim()))]
      .filter((term) => term && rest.includes(lower(term)))
      .map(maskTerm);
  };

  const preview = (text: string): AnonymizePreview => {
    const { result, count } = anonymize(text ?? '');

    return { text: result, replaced: count, leaks: leaksIn(result) };
  };

  return {
    preview,
    toLlm(text) {
      const checked = preview(text);

      if (checked.leaks.length > 0) throw new NotAnonymizedError(checked.leaks);

      return checked.text;
    },
    fromLlm(text) {
      return restore(text ?? '').result;
    },
  };
}
