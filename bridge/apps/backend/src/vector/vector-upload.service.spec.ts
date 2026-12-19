import { strToU8, zipSync } from 'fflate';

import { UploadError } from './upload-parse';
import { VectorUploadService } from './vector-upload.service';

type Row = Record<string, any>;

function build() {
  const db = { evidence: [] as Row[], sources: [] as Row[] };
  const manager = {
    delete: jest.fn(async (_entity: unknown, where: Row) => {
      db.evidence = db.evidence.filter(
        (row) => row.sourceKey !== where.sourceKey,
      );
    }),
    insert: jest.fn(async (_entity: unknown, rows: Row[]) => {
      db.evidence.push(...rows);
    }),
  };
  const evidence = {
    manager: {
      transaction: async (run: (m: typeof manager) => Promise<void>) =>
        run(manager),
    },
    delete: jest.fn(async (where: Row) => {
      const before = db.evidence.length;

      db.evidence = db.evidence.filter(
        (row) => row.sourceKey !== where.sourceKey,
      );

      return { affected: before - db.evidence.length };
    }),
  };
  const sources = {
    findOne: jest.fn(
      async ({ where }: { where: Row }) =>
        db.sources.find((row) => row.key === where.key) ?? null,
    ),
    create: (data: Row) => ({ ...data }),
    save: jest.fn(async (row: Row) => {
      db.sources = [...db.sources.filter((s) => s.key !== row.key), row];

      return row;
    }),
    delete: jest.fn(async (where: Row) => {
      const before = db.sources.length;

      db.sources = db.sources.filter((row) => row.key !== where.key);

      return { affected: before - db.sources.length };
    }),
  };
  const profile = { rebuildSoon: jest.fn() };
  const service = new VectorUploadService(
    evidence as never,
    sources as never,
    profile as never,
  );

  return { service, db, profile, evidence, sources };
}

const NOW = new Date('2027-01-10T10:00:00Z');
const cv = (text: string) => strToU8(text);

describe('VectorUploadService', () => {
  it('stores the evidence under upload:cv, notes the source, queues a rebuild and says what it found', async () => {
    const { service, db, profile } = build();
    const result = await service.ingest(
      'cv.txt',
      cv('Docker и Kubernetes'),
      NOW,
    );

    expect(result).toMatchObject({
      kind: 'cv',
      documents: ['cv.txt'],
      items: 1,
      skills: [
        {
          skillId: 'technical.infra',
          name: 'Инфраструктура и эксплуатация',
          weight: 0.3,
        },
      ],
    });
    expect(db.evidence).toHaveLength(1);
    expect(db.evidence[0].sourceKey).toBe('upload:cv');
    expect(db.sources[0]).toMatchObject({
      key: 'upload:cv',
      type: 'upload',
      items: 1,
      lastOkAt: NOW,
      lastError: null,
    });
    expect(profile.rebuildSoon).toHaveBeenCalledTimes(1);
  });

  it('replaces the earlier upload of the same kind and leaves other sources alone', async () => {
    const { service, db } = build();

    db.evidence.push({
      sourceKey: 'github:ntlstl',
      skillId: 'technical.backend',
    });
    await service.ingest('old.txt', cv('Docker'), NOW);
    await service.ingest('new.txt', cv('Prisma и переговоры'), NOW);

    const mine = db.evidence.filter((row) => row.sourceKey === 'upload:cv');

    expect(mine.map((row) => row.skillId).sort()).toEqual([
      'sales.negotiation',
      'technical.backend',
    ]);
    expect(
      db.evidence.filter((row) => row.sourceKey === 'github:ntlstl'),
    ).toHaveLength(1);
  });

  it('keeps LinkedIn and CV apart', async () => {
    const { service, db } = build();
    const zip = zipSync({ 'Skills.csv': strToU8('Name\nPostgreSQL\n') });

    await service.ingest('cv.txt', cv('Docker'), NOW);
    const result = await service.ingest('export.zip', zip, NOW);

    expect(result.kind).toBe('linkedin');
    expect(db.evidence.map((row) => row.sourceKey).sort()).toEqual([
      'upload:cv',
      'upload:linkedin',
    ]);
  });

  it('refuses a file with no skill in it and keeps what was stored', async () => {
    const { service, db, profile } = build();

    await service.ingest('cv.txt', cv('Docker'), NOW);
    profile.rebuildSoon.mockClear();

    await expect(
      service.ingest('empty.txt', cv('Люблю гулять'), NOW),
    ).rejects.toThrow('ни одного навыка');
    expect(db.evidence).toHaveLength(1);
    expect(profile.rebuildSoon).not.toHaveBeenCalled();
  });

  it('passes an unreadable file on as an UploadError', async () => {
    const { service } = build();

    await expect(service.ingest('cv.pdf', cv('x'), NOW)).rejects.toBeInstanceOf(
      UploadError,
    );
  });

  it('removes one kind: its evidence and its source, and queues a rebuild; nothing to remove is false', async () => {
    const { service, db, profile } = build();

    await service.ingest('cv.txt', cv('Docker'), NOW);
    profile.rebuildSoon.mockClear();

    expect(await service.remove('cv')).toBe(true);
    expect(db.evidence).toHaveLength(0);
    expect(db.sources).toHaveLength(0);
    expect(profile.rebuildSoon).toHaveBeenCalledTimes(1);
    expect(await service.remove('cv')).toBe(false);
  });
});
