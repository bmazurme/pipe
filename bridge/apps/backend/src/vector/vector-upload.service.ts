import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { VectorEvidence } from './entities/vector-evidence.entity';
import { VectorSource } from './entities/vector-source.entity';
import { evidenceFromUpload } from './upload-evidence';
import { UploadError, type UploadKind, parseUpload } from './upload-parse';
import { findSkill } from './taxonomy';
import { VectorProfileService } from './vector-profile.service';

export const UPLOAD_KINDS: readonly UploadKind[] = ['cv', 'linkedin'];

export function uploadSourceKey(kind: UploadKind): string {
  return `upload:${kind}`;
}

export interface UploadResult {
  kind: UploadKind;
  /** The files that were read. */
  documents: string[];
  /** Files of an archive that were left out. */
  skipped: string[];
  /** Evidence rows now kept for this kind of upload. */
  items: number;
  skills: Array<{ skillId: string; name: string; weight: number }>;
}

// CV and LinkedIn export (VECTOR-PLAN.md, stage 6). A new upload of a kind REPLACES the old one of that kind (a fresher CV is not a second CV), so the
// profile never counts the same person twice. The file is read in memory and dropped: what stays is the evidence made from it, encrypted. Nothing is sent
// to a model here; the profile's own rebuild decides that, and it sends no evidence text from uploads (only counts).
@Injectable()
export class VectorUploadService {
  constructor(
    @InjectRepository(VectorEvidence)
    private readonly evidence: Repository<VectorEvidence>,
    @InjectRepository(VectorSource)
    private readonly sources: Repository<VectorSource>,
    private readonly profile: VectorProfileService,
  ) {}

  async ingest(
    fileName: string,
    data: Uint8Array,
    now = new Date(),
  ): Promise<UploadResult> {
    const parsed = parseUpload(fileName, data);
    const items = evidenceFromUpload(parsed, now);

    if (items.length === 0) {
      throw new UploadError(
        'В файле не нашлось ни одного навыка из списка Vector. Старые данные не тронуты.',
      );
    }

    const key = uploadSourceKey(parsed.kind);

    // LinkedIn's export is several files, but each upload is a whole picture: one that brings only Skills.csv replaces what an earlier one said about
    // positions. To add a file, upload the whole archive again.
    await this.evidence.manager.transaction(async (manager) => {
      await manager.delete(VectorEvidence, { sourceKey: key });
      await manager.insert(
        VectorEvidence,
        items.map((item) => ({ ...item, sourceKey: key })),
      );
    });

    const source =
      (await this.sources.findOne({ where: { key } })) ??
      this.sources.create({ key, type: 'upload', items: 0 });

    source.lastSyncAt = now;
    source.lastOkAt = now;
    source.lastError = null;
    source.items = items.length;
    await this.sources.save(source);

    this.profile.rebuildSoon();

    const strongest = new Map<string, number>();

    for (const item of items) {
      strongest.set(
        item.skillId,
        Math.max(strongest.get(item.skillId) ?? 0, item.weight),
      );
    }

    return {
      kind: parsed.kind,
      documents: parsed.docs.map((doc) => doc.name),
      skipped: parsed.skipped,
      items: items.length,
      skills: [...strongest.entries()]
        .map(([skillId, weight]) => ({
          skillId,
          name: findSkill(skillId)?.name ?? skillId,
          weight,
        }))
        .sort(
          (a, b) => b.weight - a.weight || a.skillId.localeCompare(b.skillId),
        ),
    };
  }

  /** Forgets one kind of upload: its evidence and its source row. False = there was none. */
  async remove(kind: UploadKind): Promise<boolean> {
    const key = uploadSourceKey(kind);
    const removed = await this.evidence.delete({ sourceKey: key });
    const source = await this.sources.delete({ key });

    if ((removed.affected ?? 0) + (source.affected ?? 0) === 0) return false;

    this.profile.rebuildSoon();

    return true;
  }
}
