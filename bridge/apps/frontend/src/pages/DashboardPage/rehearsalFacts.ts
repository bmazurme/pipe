import type { DashboardRehearsal } from '../../store/api';

const CHECK_LABELS: Record<string, string> = {
  switch: 'плановый переезд',
  'red-secrets': 'секреты на red',
  'age-key': 'ключ age',
};

const DIRECTIONS: Record<string, string> = {
  'to-vm': 'с дома на облако',
  'to-pi': 'с облака домой',
};

/** «Rehearsed: the planned move home → cloud · accepted: …» — what the last run looked at and what it said. */
export function rehearsalFacts(rehearsal: DashboardRehearsal): string[] {
  const last = rehearsal.recent[0];

  if (!last) return [];

  const facts: string[] = [];

  if (DIRECTIONS[last.direction]) facts.push(`репетировали переезд ${DIRECTIONS[last.direction]}`);

  const passed = last.checks.filter((check) => check.ok).map((check) => CHECK_LABELS[check.name] ?? check.name);

  if (passed.length > 0) facts.push(`в порядке: ${passed.join(', ')}`);

  return facts;
}
