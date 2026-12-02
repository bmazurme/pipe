import { rm } from 'fs/promises';
import { extname, join } from 'path';
import { randomUUID } from 'crypto';
import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Response } from 'express';
import { InjectRepository } from '@nestjs/typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  FindOptionsWhere,
  LessThan,
  Like,
  MoreThan,
  Repository,
} from 'typeorm';

import { storageQuotaBytes, UPLOAD_DIR } from './config/multer.config';
import { ListFilesQueryDto } from './dto/list-files-query.dto';
import { UploadFileMetaDto } from './dto/upload-file-meta.dto';
import { StoredFile, StoredFileDirection } from './entities/stored-file.entity';
import { FILE_STORE, type FileStore } from './file-store/file-store';
import { type SendDone, sendStoredFile } from './file-store/send-stored-file';
import { LeaderOnly } from '../leader/leader-only.decorator';

const PRUNE_BATCH_SIZE = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

// How long a parcel that reports sent (outbound, named `<project>-<iid>.subscription.zip[.enc]` — see reports' push.ts) may wait in storage
// before it is dropped; STORAGE_REPORTS_PARCEL_DAYS overrides it, 0 switches it off. Files uploaded by hand (no channel) are never touched.
export const REPORTS_PARCEL_TTL_DAYS = 3;

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);

  constructor(
    @InjectRepository(StoredFile)
    private readonly storedFileRepository: Repository<StoredFile>,
    @Inject(FILE_STORE) private readonly store: FileStore,
  ) {}

  // A multipart upload: multer wrote the file to the staging directory; it is moved to wherever files
  // live (nothing to do for the local driver, an upload to the bucket for S3) and then recorded.
  async create(
    userId: number,
    file: Express.Multer.File,
    meta: UploadFileMetaDto = {},
  ): Promise<StoredFile> {
    const stagedPath = file.path ?? join(UPLOAD_DIR, file.filename);

    await this.assertWithinQuota(userId, file, stagedPath);
    await this.store.adopt(file.filename, stagedPath);

    return this.record(userId, file, meta);
  }

  // STORAGE_QUOTA_MB caps what one account keeps. Over it: the staged file is removed and the upload is refused with 413.
  private async assertWithinQuota(
    userId: number,
    file: Express.Multer.File,
    stagedPath: string,
  ): Promise<void> {
    const quota = storageQuotaBytes();

    if (quota === 0) {
      return;
    }

    const used = Number(
      (await this.storedFileRepository.sum('size', { userId })) ?? 0,
    );

    if (used + file.size <= quota) {
      return;
    }

    try {
      await rm(stagedPath, { force: true });
    } catch (error) {
      this.logger.warn(
        `Failed to remove rejected upload ${stagedPath}: ${error}`,
      );
    }

    const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

    throw new PayloadTooLargeException(
      `Хранилище заполнено: ${gb(used)} из ${gb(quota)} ГБ — скачайте или удалите посылки`,
    );
  }

  // The row for a file that is already stored. If it cannot be saved, the file must not be left orphaned.
  private async record(
    userId: number,
    file: Express.Multer.File,
    meta: UploadFileMetaDto,
  ): Promise<StoredFile> {
    try {
      return await this.storedFileRepository.save({
        userId,
        originalName: file.originalname,
        storedName: file.filename,
        mimeType: file.mimetype,
        size: file.size,
        channel: meta.channel ?? null,
        taskKey: meta.taskKey ?? null,
        direction: meta.direction ?? null,
      });
    } catch (error) {
      try {
        await this.store.remove(file.filename);
      } catch (removeError) {
        this.logger.warn(
          `Failed to remove orphaned upload ${file.filename}: ${removeError}`,
        );
      }
      throw error;
    }
  }

  // For files bridge itself produces (no multipart upload involved): stores the
  // bytes under a fresh name and records them like any other upload.
  async createFromBuffer(
    userId: number,
    buffer: Buffer,
    originalName: string,
    meta: UploadFileMetaDto = {},
  ): Promise<StoredFile> {
    const storedName = `${randomUUID()}${extname(originalName)}`;

    await this.store.put(storedName, buffer);

    return this.record(
      userId,
      {
        originalname: originalName,
        filename: storedName,
        mimetype: 'application/zip',
        size: buffer.length,
      } as Express.Multer.File,
      meta,
    );
  }

  async findAllByUser(
    userId: number,
    filter: ListFilesQueryDto = {},
  ): Promise<StoredFile[]> {
    return this.storedFileRepository.find({
      where: {
        userId,
        ...(filter.channel !== undefined ? { channel: filter.channel } : {}),
        ...(filter.taskKey !== undefined ? { taskKey: filter.taskKey } : {}),
        ...(filter.direction !== undefined
          ? { direction: filter.direction }
          : {}),
      },
      order: { createdAt: 'DESC' },
    });
  }

  async findOwned(id: number, userId: number): Promise<StoredFile> {
    const file = await this.storedFileRepository.findOne({
      where: { id, userId },
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }

    return file;
  }

  // Is the file's content still there (on the volume or in the bucket)? A record can outlive its file.
  async exists(file: StoredFile): Promise<boolean> {
    return (await this.store.stat(file.storedName)) !== null;
  }

  // The bytes of a stored file, for bridge's own use (Improve reads a worker's result parcel this way).
  readBytes(file: StoredFile): Promise<Buffer> {
    return this.store.readBytes(file.storedName);
  }

  // Sends the file to the client; `done` is res.download()'s callback (see sendStoredFile).
  download(res: Response, file: StoredFile, done: SendDone): void {
    sendStoredFile(
      this.store,
      res,
      file.storedName,
      { kind: 'download', filename: file.originalName },
      done,
    );
  }

  async delete(file: StoredFile): Promise<void> {
    await this.storedFileRepository.delete(file.id);

    try {
      await this.store.remove(file.storedName);
    } catch (error) {
      this.logger.warn(`Failed to remove file ${file.storedName}: ${error}`);
    }
  }

  // Opt-in retention (STORAGE_RETENTION_DAYS; unset or 0 = keep everything): drops files nobody ever
  // downloaded. Walks by id so a row whose delete keeps failing cannot stall the batches after it.
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  @LeaderOnly()
  async pruneStale(): Promise<number> {
    const days = Number(process.env.STORAGE_RETENTION_DAYS);

    if (!Number.isFinite(days) || days <= 0) {
      return 0;
    }

    const cutoff = new Date(Date.now() - days * DAY_MS);

    return this.pruneMatching(
      () => ({ createdAt: LessThan(cutoff) }),
      `older than ${days}d`,
    );
  }

  // A parcel sent through reports that nobody picked up within REPORTS_PARCEL_TTL_DAYS is dropped: the task it carries is stale by then, and
  // it holds the whole (anonymized) project context. Only what reports uploads as an outbound issue parcel qualifies — channel 'issue',
  // direction 'outbound', the `.subscription.zip` name; a file put in by hand on the Storage page has no channel and stays as it is.
  @Cron(CronExpression.EVERY_HOUR)
  @LeaderOnly()
  async pruneReportsParcels(): Promise<number> {
    const raw = process.env.STORAGE_REPORTS_PARCEL_DAYS;
    const days =
      raw === undefined || raw.trim() === ''
        ? REPORTS_PARCEL_TTL_DAYS
        : Number(raw);

    if (!Number.isFinite(days) || days <= 0) {
      return 0;
    }

    const cutoff = new Date(Date.now() - days * DAY_MS);
    const base = {
      createdAt: LessThan(cutoff),
      channel: 'issue',
      direction: StoredFileDirection.Outbound,
    };

    return this.pruneMatching(
      () => [
        { ...base, originalName: Like('%.subscription.zip') },
        { ...base, originalName: Like('%.subscription.zip.enc') },
      ],
      `of reports parcels older than ${days}d`,
    );
  }

  // Deletes (row and stored file) everything `conditions` selects, in id order and in batches, so a row whose delete keeps failing cannot
  // stall the batches after it. Never throws.
  private async pruneMatching(
    conditions: () =>
      FindOptionsWhere<StoredFile> | FindOptionsWhere<StoredFile>[],
    description: string,
  ): Promise<number> {
    let lastId = 0;
    let pruned = 0;

    try {
      for (;;) {
        const selected = conditions();
        const where = Array.isArray(selected)
          ? selected.map((entry) => ({ ...entry, id: MoreThan(lastId) }))
          : { ...selected, id: MoreThan(lastId) };
        const batch = await this.storedFileRepository.find({
          where,
          order: { id: 'ASC' },
          take: PRUNE_BATCH_SIZE,
        });

        if (batch.length === 0) {
          break;
        }

        for (const file of batch) {
          lastId = file.id;

          try {
            await this.delete(file);
            pruned++;
          } catch (error) {
            this.logger.warn(
              `Failed to prune stored file ${file.id}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    } catch (error) {
      this.logger.warn(
        `Stored file prune failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (pruned > 0) {
      this.logger.log(`Pruned ${pruned} stored files ${description}`);
    }

    return pruned;
  }
}
