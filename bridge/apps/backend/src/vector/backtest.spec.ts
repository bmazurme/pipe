import {
  type RunLine,
  type RunView,
  backtestOf,
  pickBaseline,
  quarterKey,
  sprintCheck,
  verdictOf,
} from './backtest';
import { backtestText } from './backtest-text';

const day = (iso: string) => new Date(`${iso}T09:00:00Z`);

const line = (over: Partial<RunLine>): RunLine => ({
  horizon: 1,
  rank: 1,
  directionId: 'tech-lead',
  fit: 0.6,
  score: 0.6,
  probability: null,
  gaps: [],
  ...over,
});

const run = (iso: string, ...lines: RunLine[]): RunView => ({
  runAt: day(iso),
  lines,
});

describe('pickBaseline', () => {
  it('is null without runs, or when none is 60 days older than the latest', () => {
    expect(pickBaseline([])).toBeNull();
    expect(pickBaseline([day('2027-03-01'), day('2027-02-01')])).toBeNull();
  });

  it('takes the run nearest to 90 days before the latest, among those old enough', () => {
    const picked = pickBaseline([
      day('2027-03-31'),
      day('2027-01-01'), // 89 days
      day('2026-12-01'), // 120 days
      day('2027-02-15'), // 44 days: too young
    ]);

    expect(picked?.now).toEqual(day('2027-03-31'));
    expect(picked?.then).toEqual(day('2027-01-01'));
  });
});

describe('verdictOf', () => {
  it('reads the rank now', () => {
    expect(verdictOf(1)).toBe('held');
    expect(verdictOf(3)).toBe('moved');
    expect(verdictOf(5)).toBe('fell');
    expect(verdictOf(null)).toBe('gone');
  });
});

describe('quarterKey', () => {
  it('is the calendar quarter of a local date', () => {
    expect(quarterKey('2027-01-01')).toBe('2027-Q1');
    expect(quarterKey('2027-03-31')).toBe('2027-Q1');
    expect(quarterKey('2027-04-01')).toBe('2027-Q2');
    expect(quarterKey('2027-12-31')).toBe('2027-Q4');
  });
});

describe('sprintCheck', () => {
  it('counts the items of sprints between the runs, and those on the named gaps', () => {
    const result = sprintCheck(
      [
        {
          skillId: 'a',
          sprintAt: day('2027-01-10'),
          doneAt: day('2027-01-12'),
        },
        { skillId: 'b', sprintAt: day('2027-01-10'), doneAt: null },
        {
          skillId: 'a',
          sprintAt: day('2026-12-01'),
          doneAt: day('2026-12-02'),
        },
        { skillId: 'a', sprintAt: day('2027-01-17'), doneAt: null },
      ],
      day('2027-01-01'),
      day('2027-03-31'),
      new Set(['a']),
    );

    expect(result).toEqual({ items: 3, done: 1, onGaps: 2, doneOnGaps: 1 });
  });
});

describe('backtestOf', () => {
  const skills = [
    { id: 'technical.backend', level: 4, confidence: 0.5 },
    { id: 'technical.infra', level: 1, confidence: 0.3 },
  ];

  it('says there is nothing to compare before the first forecast', () => {
    const report = backtestOf({ runs: [], skills, items: [] });

    expect(report.ready).toBe(false);
    expect(report.reason).toContain('/vector_forecast');
  });

  it('says how long to wait when the runs are too close', () => {
    const report = backtestOf({
      runs: [run('2027-01-01', line({})), run('2027-01-20', line({}))],
      skills,
      items: [],
    });

    expect(report.ready).toBe(false);
    expect(report.reason).toContain('60');
    expect(report.reason).toContain('19');
  });

  it('compares the first place of then with now, per horizon, and checks the gaps', () => {
    const report = backtestOf({
      runs: [
        run(
          '2027-01-01',
          line({
            probability: 0.4,
            gaps: [
              { skillId: 'technical.backend', have: 2, need: 4 },
              { skillId: 'technical.infra', have: 0, need: 3 },
            ],
          }),
          line({ horizon: 2, directionId: 'devops-sre', fit: 0.5 }),
        ),
        run(
          '2027-04-01',
          line({ rank: 2, directionId: 'tech-lead', fit: 0.7 }),
          line({ rank: 1, directionId: 'ai-engineer', fit: 0.8 }),
          line({ horizon: 2, rank: 1, directionId: 'devops-sre', fit: 0.55 }),
        ),
      ],
      skills,
      items: [
        {
          skillId: 'technical.infra',
          sprintAt: day('2027-02-01'),
          doneAt: day('2027-02-03'),
        },
        {
          skillId: 'technical.data',
          sprintAt: day('2027-02-08'),
          doneAt: null,
        },
      ],
    });

    expect(report.ready).toBe(true);
    expect(report.days).toBe(90);
    expect(report.horizons).toHaveLength(2);

    const [one, two] = report.horizons;

    expect(one).toMatchObject({
      horizon: 1,
      directionName: 'Техлид / архитектор',
      thenProbability: 0.4,
      nowRank: 2,
      nowFit: 0.7,
      verdict: 'moved',
      topNowName: 'Инженер LLM-продуктов',
    });
    expect(one.gaps).toEqual([
      expect.objectContaining({
        skillId: 'technical.backend',
        now: 4,
        closed: true,
      }),
      expect.objectContaining({
        skillId: 'technical.infra',
        now: 1,
        closed: false,
      }),
    ]);
    expect(two.verdict).toBe('held');
    expect(report.sprints).toEqual({
      items: 2,
      done: 1,
      onGaps: 1,
      doneOnGaps: 1,
    });
  });

  it('marks a direction that left the kept top as gone, and a skill the profile lost as «no data»', () => {
    const report = backtestOf({
      runs: [
        run(
          '2027-01-01',
          line({ gaps: [{ skillId: 'sales.pipeline', have: 1, need: 3 }] }),
        ),
        run('2027-04-01', line({ directionId: 'devops-sre' })),
      ],
      skills,
      items: [],
    });

    expect(report.horizons[0].verdict).toBe('gone');
    expect(report.horizons[0].gaps[0]).toMatchObject({
      now: null,
      closed: false,
    });
  });
});

describe('backtestText', () => {
  it('explains a report that is not ready', () => {
    expect(
      backtestText(backtestOf({ runs: [], skills: [], items: [] })),
    ).toContain('Сверка прогнозов пока невозможна');
  });

  it('writes the comparison, the gaps, the sprints and the caveat', () => {
    const text = backtestText(
      backtestOf({
        runs: [
          run(
            '2027-01-01',
            line({
              probability: 0.4,
              gaps: [{ skillId: 'technical.backend', have: 2, need: 4 }],
            }),
          ),
          run('2027-04-01', line({})),
        ],
        skills: [{ id: 'technical.backend', level: 4, confidence: 0.5 }],
        items: [],
      }),
    );

    expect(text).toContain('тогда 2027-01-01 → сейчас 2027-04-01 (90 дн.)');
    expect(text).toContain(
      'через 1 год: тогда первым стояло «Техлид / архитектор» (подгонка 60%, оценка модели 40%)',
    );
    expect(text).toContain('Сейчас оно по-прежнему первое');
    expect(text).toContain(
      'Серверная разработка: было 2, нужно 4, сейчас 4 ✅',
    );
    expect(text).toContain('Спринтов за это время не было.');
    expect(text).toContain('Это сверка, а не оценка точности');
  });
});
