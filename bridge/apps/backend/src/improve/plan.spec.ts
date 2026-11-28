import {
  formatPlan,
  MAX_STEPS,
  parsePlan,
  PLAN_FILE,
  planForPr,
  planPrompt,
  planSection,
  shouldPlan,
} from './plan';

const RAW = JSON.stringify({
  summary: 'Add the endpoint and the page.',
  steps: [
    {
      title: 'Add the endpoint',
      files: ['bridge/apps/backend/src/a.ts'],
      check: 'a.spec.ts passes',
    },
    {
      title: 'Add the page',
      files: [
        'bridge/apps/frontend/src/b.tsx',
        'bridge/apps/frontend/src/b.test.tsx',
      ],
      check: 'the page lists the rows',
    },
  ],
  risks: ['The route name is a guess'],
});

describe('shouldPlan', () => {
  it('plans a large task that a person (or a schedule) started, when switched on', () => {
    expect(shouldPlan(true, 3, 'manual')).toBe(true);
    expect(shouldPlan(true, 4, 'schedule')).toBe(true);
  });

  it.each([
    ['switched off', false, 3, 'manual'],
    ['never set', undefined, 3, 'manual'],
    ['a small task', true, 2, 'manual'],
    ['a task with no size', true, null, 'manual'],
    ['a CI repair', true, 4, 'ci'],
    ['a chat fix', true, 4, 'chat'],
    ['a conflict redo', true, 4, 'conflict'],
    ['a step up', true, 4, 'escalation'],
  ] as const)('does not plan %s', (_name, enabled, tier, trigger) => {
    expect(shouldPlan(enabled, tier, trigger)).toBe(false);
  });
});

describe('planPrompt', () => {
  it('asks for one file in a stated shape, forbids doing the work, and carries the task', () => {
    const prompt = planPrompt({
      number: 7,
      title: 'Big thing',
      body: 'Do the big thing.',
    });

    expect(prompt).toContain('#7: Big thing');
    expect(prompt).toContain('Do NOT change any existing file');
    expect(prompt).toContain(PLAN_FILE);
    expect(prompt).toContain(`At most ${MAX_STEPS} steps`);
    expect(prompt.endsWith('Do the big thing.')).toBe(true);
    expect(planPrompt({ number: 7, title: 't', body: '  ' })).toContain(
      '(the task has no description)',
    );
  });
});

describe('parsePlan', () => {
  it('reads the steps, files, checks and risks', () => {
    expect(parsePlan(RAW, '\n## answers')).toEqual({
      summary: 'Add the endpoint and the page.',
      steps: [
        {
          title: 'Add the endpoint',
          files: ['bridge/apps/backend/src/a.ts'],
          check: 'a.spec.ts passes',
        },
        {
          title: 'Add the page',
          files: [
            'bridge/apps/frontend/src/b.tsx',
            'bridge/apps/frontend/src/b.test.tsx',
          ],
          check: 'the page lists the rows',
        },
      ],
      risks: ['The route name is a guess'],
      clarifications: '\n## answers',
    });
  });

  it('drops what is not the expected shape and bounds the rest', () => {
    const plan = parsePlan(
      JSON.stringify({
        summary: 12,
        steps: [
          null,
          { title: '   ' },
          {
            title: 'x'.repeat(500),
            files: ['a.ts', 5, '', 'b'.repeat(300), ...Array(20).fill('f.ts')],
            check: 'y'.repeat(900),
          },
        ],
        risks: ['ok', '', 3, ...Array(20).fill('r')],
      }),
    );

    expect(plan.summary).toBe('');
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].title).toHaveLength(160);
    expect(plan.steps[0].files).toHaveLength(12);
    expect(plan.steps[0].files[0]).toBe('a.ts');
    expect(plan.steps[0].check).toHaveLength(400);
    expect(plan.risks).toHaveLength(8);
  });

  it('keeps at most the steps a plan may have', () => {
    const steps = Array.from({ length: 30 }, (_, i) => ({
      title: `step ${i}`,
    }));

    expect(parsePlan(JSON.stringify({ steps })).steps).toHaveLength(MAX_STEPS);
  });

  it('refuses a file that is not JSON or has no step', () => {
    expect(() => parsePlan('not json')).toThrow(/не является корректным JSON/);
    expect(() => parsePlan('{}')).toThrow(/нет ни одного шага/);
    expect(() => parsePlan('{"steps":[{"title":""}]}')).toThrow(
      /нет ни одного шага/,
    );
    expect(() => parsePlan('null')).toThrow(/нет ни одного шага/);
  });
});

describe('formatPlan', () => {
  it('is the plan as a message, ending with what approval means', () => {
    const text = formatPlan(
      parsePlan(RAW),
      { issueNumber: 7, issueTitle: 'Big thing' },
      { tier: 3, pageUrl: 'https://bridge.example/improve' },
    );

    expect(text).toBe(
      [
        '🗺 План к задаче #7 «Big thing» (ярус 3)',
        '',
        'Add the endpoint and the page.',
        '',
        '1. Add the endpoint',
        '   файлы: bridge/apps/backend/src/a.ts',
        '   готово, когда: a.spec.ts passes',
        '2. Add the page',
        '   файлы: bridge/apps/frontend/src/b.tsx, bridge/apps/frontend/src/b.test.tsx',
        '   готово, когда: the page lists the rows',
        '',
        'Риски и допущения:',
        '• The route name is a guess',
        '',
        'Исполнитель пойдёт по этим шагам по порядку и после каждого запустит проверку. Без вашего «да» работа не начнётся.',
        'Страница Improve: https://bridge.example/improve',
      ].join('\n'),
    );
  });

  it('copes with a bare plan and stays within a Telegram message', () => {
    const bare = formatPlan(
      parsePlan('{"steps":[{"title":"Do it"}]}'),
      { issueNumber: null, issueTitle: 't' },
      { tier: null },
    );

    expect(bare).toContain('1. Do it');
    expect(bare).not.toContain('файлы:');
    expect(bare).not.toContain('Риски');

    const huge = parsePlan(
      JSON.stringify({
        summary: 's'.repeat(600),
        steps: Array.from({ length: 12 }, () => ({
          title: 't'.repeat(160),
          files: Array(12).fill('p'.repeat(200)),
          check: 'c'.repeat(400),
        })),
        risks: Array(8).fill('r'.repeat(400)),
      }),
    );

    expect(
      formatPlan(huge, { issueNumber: 1, issueTitle: 't' }, { tier: 4 }).length,
    ).toBeLessThanOrEqual(3900);
  });
});

describe('planSection', () => {
  it('tells the executor to follow the steps in order, checking after each', () => {
    const section = planSection(
      parsePlan(RAW, "\n## The owner's answers\n- Q: a\n  A: b"),
    );

    expect(section).toContain("## The owner's answers");
    expect(section).toContain('## The plan the owner approved — follow it');
    expect(section).toContain(
      'Do the steps IN THIS ORDER. After each step run `node scripts/verify-changed.mjs`',
    );
    expect(section).toContain(
      '1. Add the endpoint\n   files: bridge/apps/backend/src/a.ts\n   done when: a.spec.ts passes',
    );
    expect(section).toContain('2. Add the page');
    expect(section).toContain('Risks the planner named');
    expect(section).not.toMatch(/\n\n\n/);
  });

  it('works without answers, risks or a summary', () => {
    const section = planSection(parsePlan('{"steps":[{"title":"Do it"}]}'));

    // Set apart from the task's own text it is appended to.
    expect(section.startsWith('\n## The plan the owner approved')).toBe(true);
    expect(section).toContain('1. Do it');
    expect(section).not.toContain('Risks the planner named');
  });
});

describe('planForPr', () => {
  it('is the approved plan for the description', () => {
    expect(planForPr(parsePlan(RAW))).toBe(
      [
        '**План, утверждённый владельцем:**',
        '',
        'Add the endpoint and the page.',
        '',
        '1. Add the endpoint — готово, когда: a.spec.ts passes',
        '2. Add the page — готово, когда: the page lists the rows',
        '',
        'Риски и допущения:',
        '- The route name is a guess',
      ].join('\n'),
    );
  });
});
