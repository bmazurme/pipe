import { findSkill } from './taxonomy';

// Names of the repositories Vector proposes (VECTOR-PLAN.md, stage 5). Pure.

// What GitHub allows in a repository name, tightened: it must start with a letter or a digit, so a name can never be read as an option of a command
// the owner may be told to type (`gh repo create <name>`), and `..` and a trailing `.git` or `.` (which GitHub rewrites or refuses) are out.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function isValidRepoName(name: string): boolean {
  return (
    NAME_RE.test(name) &&
    !name.includes('..') &&
    !name.endsWith('.') &&
    !name.toLowerCase().endsWith('.git')
  );
}

/** `technical.backend` → `backend`; anything that is not a letter or a digit becomes a hyphen. */
export function slugOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/^[a-z]+\./, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/** A name for a practice project of a skill: `vector-backend-2612` (the month makes a second project of the same skill a different name). */
export function repoNameFor(skillId: string, now: Date): string {
  const yymm = `${String(now.getUTCFullYear()).slice(2)}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const slug = slugOf(skillId) || 'practice';

  return `vector-${slug}-${yymm}`;
}

/** The one-line description GitHub shows under the name. */
export function repoDescription(skillId: string): string {
  const name = findSkill(skillId)?.name ?? skillId;

  return `Практический проект: ${name}`.slice(0, 200);
}
