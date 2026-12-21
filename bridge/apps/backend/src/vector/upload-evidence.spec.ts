import {
  CLAIM_MAX,
  LEXICON,
  claimWeight,
  evidenceFromUpload,
  matchSkills,
  parseMonthYear,
} from './upload-evidence';
import type { ParsedUpload, UploadDoc } from './upload-parse';
import { findSkill } from './taxonomy';

const NOW = new Date('2027-01-10T10:00:00Z');

const doc = (over: Partial<UploadDoc>): UploadDoc => ({
  name: 'x',
  role: 'text',
  text: '',
  rows: [],
  ...over,
});

const upload = (
  kind: ParsedUpload['kind'],
  ...docs: UploadDoc[]
): ParsedUpload => ({
  kind,
  docs,
  skipped: [],
});

describe('LEXICON', () => {
  it('names only skills of the taxonomy, and every term compiles', () => {
    for (const [skillId, terms] of Object.entries(LEXICON)) {
      expect(findSkill(skillId)).toBeDefined();
      expect(terms.length).toBeGreaterThan(0);

      for (const term of terms) {
        expect(() => new RegExp(`(?:${term})`, 'giu')).not.toThrow();
      }
    }
  });
});

describe('matchSkills', () => {
  it('matches whole words only, in either alphabet', () => {
    expect(matchSkills('использовал mysql').get('technical.data')).toEqual([
      'mysql',
    ]);
    expect(matchSkills('postgresqlish').size).toBe(0);
    expect(
      matchSkills('вел продажи и переговоры').get('sales.pipeline'),
    ).toEqual(['продажи']);
    expect(matchSkills('переговоры').get('sales.negotiation')).toEqual([
      'переговоры',
    ]);
  });

  it('lists each distinct word once, lower-cased', () => {
    expect(
      matchSkills('Docker, DOCKER, Kubernetes').get('technical.infra'),
    ).toEqual(['docker', 'kubernetes']);
  });

  it('finds nothing where nothing is said', () => {
    expect(matchSkills('Люблю гулять с собакой').size).toBe(0);
  });
});

describe('claimWeight', () => {
  it('starts at 0.2, grows by 0.1 a word and never passes CLAIM_MAX', () => {
    expect(claimWeight(1)).toBe(0.2);
    expect(claimWeight(3)).toBe(0.4);
    expect(claimWeight(40)).toBe(CLAIM_MAX);
  });
});

describe('parseMonthYear', () => {
  it('reads «Jan 2021», «03/2019» and «2018»', () => {
    expect(parseMonthYear('Jan 2021')).toEqual(
      new Date('2021-01-01T00:00:00Z'),
    );
    expect(parseMonthYear('03/2019')).toEqual(new Date('2019-03-01T00:00:00Z'));
    expect(parseMonthYear('2018')).toEqual(new Date('2018-01-01T00:00:00Z'));
  });

  it('is null without a year', () => {
    expect(parseMonthYear('')).toBeNull();
    expect(parseMonthYear(undefined)).toBeNull();
    expect(parseMonthYear('present')).toBeNull();
  });
});

describe('evidenceFromUpload', () => {
  it('makes one claim per skill from a text CV, dated by the upload', () => {
    const items = evidenceFromUpload(
      upload('cv', doc({ text: 'Node.js, NestJS, Docker и переговоры' })),
      NOW,
    );
    const backend = items.find((item) => item.skillId === 'technical.backend');

    expect(backend).toMatchObject({
      ref: 'cv',
      weight: 0.3,
      observedAt: NOW,
    });
    expect(backend?.text).toBe('Резюме: node.js, nestjs');
    expect(items.map((item) => item.skillId).sort()).toEqual([
      'sales.negotiation',
      'technical.backend',
      'technical.infra',
    ]);
  });

  it('keeps the same hash when the same file is uploaded another day', () => {
    const file = upload('cv', doc({ text: 'Docker' }));
    const a = evidenceFromUpload(file, NOW)[0];
    const b = evidenceFromUpload(file, new Date('2027-03-01T00:00:00Z'))[0];

    expect(a.hash).toBe(b.hash);
  });

  it('reads the names of a LinkedIn skills list, including a short one like Go', () => {
    const items = evidenceFromUpload(
      upload(
        'linkedin',
        doc({
          role: 'skills',
          rows: [{ name: 'Go' }, { name: 'Docker' }, { name: 'Гольф' }],
        }),
      ),
      NOW,
    );

    expect(items.map((item) => item.skillId).sort()).toEqual([
      'technical.backend',
      'technical.infra',
    ]);
  });

  it('dates a finished position by its end and hides the company behind a digest', () => {
    const items = evidenceFromUpload(
      upload(
        'linkedin',
        doc({
          role: 'positions',
          rows: [
            {
              title: 'Менеджер по продажам',
              'company name': 'СекретныйКлиент',
              description: 'Вёл воронку в amoCRM, переговоры',
              'started on': 'Jan 2019',
              'finished on': 'Jan 2022',
            },
          ],
        }),
      ),
      NOW,
    );

    expect(items.length).toBeGreaterThan(0);

    for (const item of items) {
      expect(item.observedAt).toEqual(new Date('2022-01-01T00:00:00Z'));
      expect(item.ref).toMatch(/^[0-9a-f]{16}$/);
      expect(item.ref).not.toContain('Секретный');
      expect(item.weight).toBeLessThanOrEqual(0.55);
    }

    expect(items[0].text).toContain('СекретныйКлиент');
  });

  it('dates a current position by the upload', () => {
    const items = evidenceFromUpload(
      upload(
        'linkedin',
        doc({
          role: 'positions',
          rows: [{ title: 'DevOps', 'started on': '2024' }],
        }),
      ),
      NOW,
    );

    expect(items[0].observedAt).toEqual(NOW);
    expect(items[0].text).toContain('2024–сейчас');
  });

  it('gives a certificate a fixed weight', () => {
    const items = evidenceFromUpload(
      upload(
        'linkedin',
        doc({
          role: 'certifications',
          rows: [
            { name: 'Certified Kubernetes Administrator', authority: 'CNCF' },
          ],
        }),
      ),
      NOW,
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ skillId: 'technical.infra', weight: 0.4 });
  });

  it('keeps one item per (ref, skill) when a row repeats', () => {
    const row = { title: 'Backend', 'company name': 'A', 'started on': '2020' };
    const items = evidenceFromUpload(
      upload('linkedin', doc({ role: 'positions', rows: [row, row] })),
      NOW,
    );

    const keys = items.map((item) => `${item.ref}|${item.skillId}`);

    expect(new Set(keys).size).toBe(keys.length);
  });

  it('is empty for a document that says nothing', () => {
    expect(
      evidenceFromUpload(upload('cv', doc({ text: 'Люблю гулять' })), NOW),
    ).toEqual([]);
  });
});
