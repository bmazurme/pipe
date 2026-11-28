// A13 — plan a large task before it is done, and let the owner say yes. A task the router sizes at tier 3–4 (a day-scale change touching several places, or a
// design decision) is where a wrong turn is expensive: a model that guesses the shape wrong spends the whole run on the wrong thing, and the owner finds out in
// the pull request. So when the owner has switched it on, a worker first PLANS — reads the task and the repository and writes down the steps, the files they
// touch and what could go wrong — the owner approves or declines that in Telegram (or on the Improve page), and only then the work is done, following the
// approved steps in order with the check run after each one. Pure; ImproveService does the starting and waiting (it mirrors A6's reading before a run).

import type { ImproveTrigger } from './entities/improve-run.entity';

export const PLAN_FILE = 'PIPE_PLAN.json';
// Planning is reasoning about structure: a model a step above the cheap one (A6 reads with Haiku), but not Opus for every large task.
export const PLAN_MODEL = 'sonnet';
// Tiers of the router (router-policy.ts): 1 trivial … 4 the hardest. From this one a task is planned.
export const PLAN_FROM_TIER = 3;
// A run somebody started (by hand or by a schedule); a CI repair, a chat fix and a conflict redo continue work whose shape is already known.
export const PLAN_TRIGGERS: ImproveTrigger[] = ['manual', 'schedule'];

export const MAX_STEPS = 12;
const MAX_TEXT = 400;
const MAX_FILES_PER_STEP = 12;
const MAX_RISKS = 8;

export function shouldPlan(
  enabled: boolean | null | undefined,
  tier: number | null,
  trigger: ImproveTrigger,
): boolean {
  return (
    enabled === true &&
    tier !== null &&
    tier >= PLAN_FROM_TIER &&
    PLAN_TRIGGERS.includes(trigger)
  );
}

export interface PlanStep {
  title: string;
  /** Files the step is expected to touch (repository paths). */
  files: string[];
  /** How the step is known to be done (a test, a command, a visible result). */
  check: string;
}

export interface Plan {
  summary: string;
  steps: PlanStep[];
  risks: string[];
  /** What the owner answered before the run (A6), kept so the real run still gets it after the plan is approved. */
  clarifications: string;
  /** The router's size tier of the task, for the message. */
  tier?: number | null;
}

export function planPrompt(issue: {
  number: number;
  title: string;
  body: string;
}): string {
  return [
    `## Plan this task BEFORE anyone does it (issue #${issue.number}: ${issue.title})`,
    '',
    'Do NOT change any existing file and do NOT start the work. Read CLAUDE.md, the task below and the parts of the repository it concerns, then write down how a careful engineer would do it — in steps small enough that each can be checked on its own, in the order they have to happen.',
    '',
    `Produce exactly one new file, \`${PLAN_FILE}\`, at the repository root: valid JSON, nothing else in it:`,
    '{',
    '  "summary": "one or two sentences: what will be built and the approach chosen",',
    `  "steps": [ { "title": "imperative, specific", "files": ["repository/paths/the/step/touches"], "check": "how this step is known to be done — a test that must pass, a command, a visible result" } ],`,
    '  "risks": ["what could go wrong or be wrong about this plan: a guess you had to make, something that may break, a part you are unsure of"]',
    '}',
    '',
    `At most ${MAX_STEPS} steps; if the task needs more, the first ${MAX_STEPS} are the plan and the rest is a risk. Name real files (the ones that exist, or the ones that will be created). Put the shaky parts in risks, honestly — a plan that sounds sure about everything is worth less. If the task is in fact small and one step is enough, say so: one step.`,
    '',
    '---',
    '',
    issue.body.trim() || '(the task has no description)',
  ].join('\n');
}

const text = (value: unknown, max = MAX_TEXT): string =>
  typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim().slice(0, max)
    : '';

/** The plan a worker wrote — an untrusted file (a model had its hands on that folder): only the expected shape is kept, and bounded. */
export function parsePlan(raw: string, clarifications = ''): Plan {
  let data: unknown;

  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`${PLAN_FILE} не является корректным JSON`);
  }

  const value = (data ?? {}) as Record<string, unknown>;
  const list = Array.isArray(value.steps) ? value.steps : [];
  const steps: PlanStep[] = [];

  for (const entry of list) {
    const step = (entry ?? {}) as Record<string, unknown>;
    const title = text(step.title, 160);

    if (!title) continue;

    steps.push({
      title,
      files: (Array.isArray(step.files) ? step.files : [])
        .filter((file): file is string => typeof file === 'string')
        .map((file) => file.trim())
        .filter((file) => file !== '' && file.length <= 200)
        .slice(0, MAX_FILES_PER_STEP),
      check: text(step.check),
    });

    if (steps.length === MAX_STEPS) break;
  }

  if (steps.length === 0) throw new Error(`В ${PLAN_FILE} нет ни одного шага`);

  return {
    summary: text(value.summary, 600),
    steps,
    risks: (Array.isArray(value.risks) ? value.risks : [])
      .map((risk) => text(risk))
      .filter(Boolean)
      .slice(0, MAX_RISKS),
    clarifications,
  };
}

/** The plan as a Telegram message (plain text) — what the owner approves or declines. */
export function formatPlan(
  plan: Plan,
  run: { issueNumber: number | null; issueTitle: string },
  options: { tier: number | null; pageUrl?: string },
): string {
  const lines = [
    `🗺 План к задаче #${run.issueNumber} «${run.issueTitle.slice(0, 80)}»${options.tier !== null ? ` (ярус ${options.tier})` : ''}`,
  ];

  if (plan.summary) lines.push('', plan.summary);

  lines.push('');
  plan.steps.forEach((step, index) => {
    lines.push(`${index + 1}. ${step.title}`);

    if (step.files.length > 0) lines.push(`   файлы: ${step.files.join(', ')}`);
    if (step.check) lines.push(`   готово, когда: ${step.check}`);
  });

  if (plan.risks.length > 0) {
    lines.push(
      '',
      'Риски и допущения:',
      ...plan.risks.map((risk) => `• ${risk}`),
    );
  }

  lines.push(
    '',
    'Исполнитель пойдёт по этим шагам по порядку и после каждого запустит проверку. Без вашего «да» работа не начнётся.',
  );

  if (options.pageUrl) lines.push(`Страница Improve: ${options.pageUrl}`);

  return lines.join('\n').slice(0, 3900);
}

/** What goes into the real task once the plan is approved: the owner's answers (A6) and the steps to follow. */
export function planSection(plan: Plan): string {
  return [
    plan.clarifications,
    '',
    '## The plan the owner approved — follow it',
    '',
    plan.summary ? `${plan.summary}\n` : '',
    'Do the steps IN THIS ORDER. After each step run `node scripts/verify-changed.mjs` and do not go to the next step until it passes (fix what it shows first). If a step turns out to be wrong or impossible, do not improvise beyond the plan: do what the plan can still deliver and say plainly in the pull request which step you changed and why.',
    '',
    ...plan.steps.flatMap((step, index) => [
      `${index + 1}. ${step.title}`,
      ...(step.files.length > 0 ? [`   files: ${step.files.join(', ')}`] : []),
      ...(step.check ? [`   done when: ${step.check}`] : []),
    ]),
    ...(plan.risks.length > 0
      ? [
          '',
          'Risks the planner named (keep an eye on them):',
          ...plan.risks.map((risk) => `- ${risk}`),
        ]
      : []),
  ]
    .filter((line, index, all) => !(line === '' && all[index - 1] === ''))
    .join('\n');
}

/** The plan for the pull request's description. */
export function planForPr(plan: Plan): string {
  return [
    '**План, утверждённый владельцем:**',
    ...(plan.summary ? ['', plan.summary] : []),
    '',
    ...plan.steps.map(
      (step, index) =>
        `${index + 1}. ${step.title}${step.check ? ` — готово, когда: ${step.check}` : ''}`,
    ),
    ...(plan.risks.length > 0
      ? ['', 'Риски и допущения:', ...plan.risks.map((risk) => `- ${risk}`)]
      : []),
  ].join('\n');
}
