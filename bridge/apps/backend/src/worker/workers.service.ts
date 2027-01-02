import {
  ConflictException,
  Injectable,
  OnModuleInit,
  NotFoundException,
  UnauthorizedException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import {
  generateEnrollCode,
  generateWorkerKey,
  hashSecret,
  WorkerKeysService,
} from '../auth/worker-keys.service';
import {
  CreateWorkerDto,
  CreatedWorkerResponseDto,
  DeletedWorkerResponseDto,
  EnrollWorkerDto,
  EnrolledWorkerResponseDto,
  UpdateWorkerDto,
  WorkerConfigResponseDto,
  WorkerResponseDto,
} from './dto/worker-fleet.dto';
import { VpnConnectionsService } from '../vpn/vpn-connections.service';
import { VpnLinkResolver } from '../vpn/vpn-link-resolver.service';
import { isSubscriptionUrl, parseVlessLink } from './vless-link';
import { touchWorker } from './worker-touch';
import { ClaudeCredential } from './entities/claude-credential.entity';
import { Job, JobStatus } from './entities/job.entity';
import { Worker } from './entities/worker.entity';
import type { WorkerVpnSource } from './capabilities';
import type { VpnConnection } from '../vpn/entities/vpn-connection.entity';
import { WorkerHeartbeatService } from './worker-heartbeat.service';
import { isWorkerOnline } from './worker-online';

// How long a freshly issued enrollment code can be redeemed.
export const ENROLL_TTL_MS = 30 * 60 * 1000;

export const WORKER_DELETED_MESSAGE =
  'The worker was deleted by the owner while it was running this job — run it again';

const ACTIVE_STATUSES = [JobStatus.Claimed, JobStatus.Running];

@Injectable()
export class WorkersService implements OnModuleInit {
  constructor(
    @InjectRepository(Worker)
    private readonly workers: Repository<Worker>,
    @InjectRepository(Job)
    private readonly jobs: Repository<Job>,
    @InjectRepository(ClaudeCredential)
    private readonly credentials: Repository<ClaudeCredential>,
    private readonly heartbeats: WorkerHeartbeatService,
    private readonly workerKeys: WorkerKeysService,
    private readonly vpnConnections: VpnConnectionsService,
    private readonly vpnLinks: VpnLinkResolver,
  ) {}

  onModuleInit(): void {
    this.workerKeys.useLookup((hash) => this.findPrincipalByKeyHash(hash));
  }

  // What the worker-key guard needs and nothing more: the worker a key hash belongs to.
  findPrincipalByKeyHash(
    keyHash: string,
  ): Promise<{ id: number; userId: number } | null> {
    return this.workers.findOne({
      where: { keyHash },
      select: { id: true, userId: true },
    });
  }

  // A worker can only be bound to one of the owner's own tokens.
  private async assertCredentialOwned(
    userId: number,
    credentialId: number | null | undefined,
  ): Promise<void> {
    if (credentialId === null || credentialId === undefined) return;

    if (!(await this.credentials.existsBy({ id: credentialId, userId }))) {
      throw new BadRequestException('Claude token not found');
    }
  }

  // '' or null clears; anything else must be a link the worker can run a tunnel with.
  private async normalizeVpnLink(
    raw: string | null | undefined,
  ): Promise<string | null> {
    const link = raw?.trim() ?? '';

    if (link === '') return null;

    try {
      if (isSubscriptionUrl(link)) {
        // A subscription link is fetched now, so a wrong one is refused here and not found out when the worker polls.
        await this.vpnLinks.checkSubscription(link);

        return link;
      }

      parseVlessLink(link);
    } catch (error) {
      throw new BadRequestException(
        `VPN: ${error instanceof Error ? error.message : 'неверная ссылка'}`,
      );
    }

    return link;
  }

  // The VPN page connection a worker's tunnel comes from, as its card shows it: the one it picked, or the page's active one.
  private vpnConnectionOf(
    worker: Worker,
    connections: VpnConnection[],
  ): { id: number; name: string; host: string } | null {
    const found =
      worker.vpnSource === 'connection'
        ? connections.find((entry) => entry.id === worker.vpnConnectionId)
        : worker.vpnSource === 'active'
          ? connections.find((entry) => entry.isActive)
          : undefined;

    return found
      ? { id: found.id, name: found.name, host: found.serverAddress }
      : null;
  }

  // 'link' keeps the worker's own link; 'connection' and 'active' take it from the VPN page, so a stray pasted link is dropped there.
  private async applyVpnSource(
    worker: Worker,
    dto: { vpnSource?: WorkerVpnSource; vpnConnectionId?: number | null },
  ): Promise<void> {
    if (dto.vpnSource === undefined && dto.vpnConnectionId === undefined) {
      return;
    }

    const source = dto.vpnSource ?? worker.vpnSource ?? 'link';

    if (source === 'connection') {
      const id = dto.vpnConnectionId ?? worker.vpnConnectionId;

      if (id === null || id === undefined) {
        throw new BadRequestException('VPN: выберите подключение');
      }

      const connections = await this.vpnConnections.findAll();

      if (!connections.some((entry) => entry.id === id)) {
        throw new BadRequestException('VPN: подключение не найдено');
      }

      worker.vpnConnectionId = id;
    } else {
      worker.vpnConnectionId = null;
    }

    worker.vpnSource = source;
  }

  // The token a worker was bound to in its settings (null = none).
  async claudeCredentialIdOf(workerId: number): Promise<number | null> {
    const worker = await this.workers.findOne({
      where: { id: workerId },
      select: { id: true, claudeCredentialId: true },
    });

    return worker?.claudeCredentialId ?? null;
  }

  private async activeJobCounts(
    userId: number,
  ): Promise<{ byId: Map<number, number>; byName: Map<string, number> }> {
    const rows = await this.jobs
      .createQueryBuilder('job')
      .select('job.workerId', 'workerId')
      .addSelect('job.workerName', 'workerName')
      .addSelect('COUNT(*)', 'count')
      .where('job.userId = :userId', { userId })
      .andWhere('job.status IN (:...statuses)', { statuses: ACTIVE_STATUSES })
      .groupBy('job.workerId')
      .addGroupBy('job.workerName')
      .getRawMany<{
        workerId: number | null;
        workerName: string | null;
        count: string;
      }>();
    const byId = new Map<number, number>();
    const byName = new Map<string, number>();

    for (const row of rows) {
      const count = Number(row.count);

      if (row.workerId !== null) {
        byId.set(row.workerId, (byId.get(row.workerId) ?? 0) + count);
      } else if (row.workerName) {
        byName.set(row.workerName, (byName.get(row.workerName) ?? 0) + count);
      }
    }

    return { byId, byName };
  }

  // The workers the owner added, plus the ones that still authenticate with a personal API key (known only by the
  // name they report) — so nothing that is running is hidden from the page.
  async list(userId: number): Promise<WorkerResponseDto[]> {
    const now = new Date();
    const [managed, legacy, counts, connections] = await Promise.all([
      this.workers.find({ where: { userId }, order: { id: 'ASC' } }),
      this.heartbeats.listForUser(userId),
      this.activeJobCounts(userId),
      this.vpnConnections.findAll(),
    ]);
    const managedNames = new Set(managed.map((worker) => worker.name));

    return [
      ...managed.map((worker) =>
        WorkerResponseDto.fromWorker(
          worker,
          counts.byId.get(worker.id) ?? 0,
          isWorkerOnline(worker.lastSeenAt, now.getTime()),
          now,
          this.vpnConnectionOf(worker, connections),
        ),
      ),
      ...legacy
        .filter((entry) => !managedNames.has(entry.name))
        .map((entry) =>
          WorkerResponseDto.legacy(
            entry.name,
            entry.lastSeenAt,
            counts.byName.get(entry.name) ?? 0,
            entry.isUp,
          ),
        ),
    ];
  }

  // What the app shell's "is some worker up" poll needs, without the full worker list: no jobs aggregate, and only
  // the columns it reads (so the encrypted vpnLink is never decrypted). Same answer as list() for these fields.
  async upHeartbeats(
    userId: number,
  ): Promise<{ name: string; lastSeenAt: Date; isUp: boolean }[]> {
    const now = Date.now();
    const [managed, legacy] = await Promise.all([
      this.workers.find({
        where: { userId },
        select: {
          id: true,
          name: true,
          enabled: true,
          keyHash: true,
          lastSeenAt: true,
        },
        order: { id: 'ASC' },
      }),
      this.heartbeats.listForUser(userId),
    ]);
    const managedNames = new Set(managed.map((worker) => worker.name));

    return [
      ...managed.flatMap((worker) =>
        worker.lastSeenAt
          ? [
              {
                name: worker.name,
                lastSeenAt: worker.lastSeenAt,
                isUp:
                  worker.keyHash !== null &&
                  worker.enabled &&
                  isWorkerOnline(worker.lastSeenAt, now),
              },
            ]
          : [],
      ),
      ...legacy
        .filter((entry) => !managedNames.has(entry.name))
        .map((entry) => ({
          name: entry.name,
          lastSeenAt: entry.lastSeenAt,
          isUp: entry.isUp,
        })),
    ];
  }

  async findOwned(id: number, userId: number): Promise<Worker> {
    const worker = await this.workers.findOneBy({ id, userId });

    if (!worker) {
      throw new NotFoundException('Worker not found');
    }

    return worker;
  }

  private async assertNameFree(
    userId: number,
    name: string,
    exceptId?: number,
  ): Promise<void> {
    const existing = await this.workers.findOneBy({ userId, name });

    if (existing && existing.id !== exceptId) {
      throw new ConflictException(`A worker named "${name}" already exists`);
    }
  }

  async create(
    userId: number,
    dto: CreateWorkerDto,
  ): Promise<CreatedWorkerResponseDto> {
    const name = dto.name.trim();

    await this.assertNameFree(userId, name);
    await this.assertCredentialOwned(userId, dto.claudeCredentialId);

    const { code, hash } = generateEnrollCode();
    const expires = new Date(Date.now() + ENROLL_TTL_MS);
    const draft = this.workers.create({
      userId,
      name,
      enabled: true,
      keyHash: null,
      keyPrefix: null,
      enrollCodeHash: hash,
      enrollExpiresAt: expires,
      models: dto.models ?? null,
      pollIntervalSec: dto.pollIntervalSec ?? 10,
      jobTimeoutSec: dto.jobTimeoutSec ?? 1800,
      proxyUrl: dto.proxyUrl?.trim() || null,
      chatEnabled: dto.chatEnabled ?? true,
      jobsEnabled: dto.jobsEnabled ?? true,
      claudeCredentialId: dto.claudeCredentialId ?? null,
      vpnLink: await this.normalizeVpnLink(dto.vpnLink),
      // Unless the owner says otherwise (a source, or a link of this worker's own) the worker follows the active connection.
      vpnSource: dto.vpnSource ?? (dto.vpnLink?.trim() ? 'link' : 'active'),
      vpnConnectionId: null,
      capabilities: dto.capabilities?.length ? dto.capabilities : null,
    });

    await this.applyVpnSource(draft, dto);

    const worker = await this.workers.save(draft);

    const vpnConnection = this.vpnConnectionOf(
      worker,
      await this.vpnConnections.findAll(),
    );

    return {
      worker: WorkerResponseDto.fromWorker(
        worker,
        0,
        false,
        new Date(),
        vpnConnection,
      ),
      enrollCode: code,
      enrollExpiresAt: expires,
    };
  }

  async update(
    id: number,
    userId: number,
    dto: UpdateWorkerDto,
  ): Promise<WorkerResponseDto> {
    const worker = await this.findOwned(id, userId);

    if (dto.name !== undefined) {
      const name = dto.name.trim();

      await this.assertNameFree(userId, name, worker.id);
      worker.name = name;
    }
    if (dto.enabled !== undefined) worker.enabled = dto.enabled;
    if (dto.models !== undefined) worker.models = dto.models;
    if (dto.pollIntervalSec !== undefined)
      worker.pollIntervalSec = dto.pollIntervalSec;
    if (dto.jobTimeoutSec !== undefined)
      worker.jobTimeoutSec = dto.jobTimeoutSec;
    if (dto.proxyUrl !== undefined)
      worker.proxyUrl = dto.proxyUrl?.trim() || null;
    if (dto.chatEnabled !== undefined) worker.chatEnabled = dto.chatEnabled;
    if (dto.jobsEnabled !== undefined) worker.jobsEnabled = dto.jobsEnabled;
    if (dto.claudeCredentialId !== undefined) {
      await this.assertCredentialOwned(userId, dto.claudeCredentialId);
      worker.claudeCredentialId = dto.claudeCredentialId;
    }
    if (dto.limitsRefreshMin !== undefined) {
      worker.limitsRefreshMin = dto.limitsRefreshMin;
    }
    if (dto.vpnLink !== undefined) {
      worker.vpnLink = await this.normalizeVpnLink(dto.vpnLink);
      // A link pasted for this worker is a statement of its own: it is what the worker runs, not the page's active connection.
      if (worker.vpnLink && dto.vpnSource === undefined) {
        worker.vpnSource = 'link';
        worker.vpnConnectionId = null;
      }
    }
    await this.applyVpnSource(worker, dto);
    if (dto.capabilities !== undefined) {
      worker.capabilities = dto.capabilities.length ? dto.capabilities : null;
    }

    const saved = await this.workers.save(worker);
    const [counts, connections] = await Promise.all([
      this.activeJobCounts(userId),
      this.vpnConnections.findAll(),
    ]);

    return WorkerResponseDto.fromWorker(
      saved,
      counts.byId.get(saved.id) ?? 0,
      isWorkerOnline(saved.lastSeenAt),
      new Date(),
      this.vpnConnectionOf(saved, connections),
    );
  }

  // "Refresh limits": the worker notices on its next settings fetch and probes once. Only an enrolled worker can answer.
  async requestLimitsRefresh(id: number, userId: number): Promise<void> {
    const worker = await this.findOwned(id, userId);

    if (worker.keyHash === null) {
      throw new ConflictException('The worker is not connected yet');
    }

    worker.limitsRefreshRequestedAt = new Date();
    await this.workers.save(worker);
  }

  // Connect (or reconnect) a worker: a new one-time code. If the worker was already enrolled its old key stops working
  // now, so a lost or copied key is revoked by simply enrolling again.
  async renewEnrollment(
    id: number,
    userId: number,
  ): Promise<CreatedWorkerResponseDto> {
    const worker = await this.findOwned(id, userId);
    const { code, hash } = generateEnrollCode();
    const expires = new Date(Date.now() + ENROLL_TTL_MS);

    worker.enrollCodeHash = hash;
    worker.enrollExpiresAt = expires;
    worker.keyHash = null;
    worker.keyPrefix = null;

    const saved = await this.workers.save(worker);

    return {
      worker: WorkerResponseDto.fromWorker(
        saved,
        0,
        false,
        new Date(),
        this.vpnConnectionOf(saved, await this.vpnConnections.findAll()),
      ),
      enrollCode: code,
      enrollExpiresAt: expires,
    };
  }

  // The worker presents the code it was given; in return it gets its own key, once. The code is single-use.
  async enroll(dto: EnrollWorkerDto): Promise<EnrolledWorkerResponseDto> {
    const { key, prefix, hash } = generateWorkerKey();
    const hostname = dto.hostname?.trim();
    const version = dto.version?.trim();

    // One conditional UPDATE (compare-and-set): of two concurrent redemptions of the same code
    // only one matches the row, the other updates nothing and is refused.
    const result = await this.workers
      .createQueryBuilder()
      .update(Worker)
      .set({
        keyHash: hash,
        keyPrefix: prefix,
        enrollCodeHash: null,
        enrollExpiresAt: null,
        lastSeenAt: new Date(),
        ...(hostname ? { hostname } : {}),
        ...(version ? { version } : {}),
      })
      .where('"enrollCodeHash" = :codeHash AND "enrollExpiresAt" > now()', {
        codeHash: hashSecret(dto.code.trim()),
      })
      .returning(['id', 'name'])
      .execute();

    const worker = (
      result.raw as { id: number; name: string }[] | undefined
    )?.[0];

    if (!result.affected || !worker) {
      throw new UnauthorizedException('Invalid or expired enrollment code');
    }

    return { workerId: worker.id, name: worker.name, key };
  }

  // Deleting a worker revokes its key at once (its next call is refused), fails what it was running, and frees any
  // queued job that was pinned to it (the pin disappears with the row).
  async remove(id: number, userId: number): Promise<DeletedWorkerResponseDto> {
    const worker = await this.findOwned(id, userId);

    return this.workers.manager.transaction(async (manager) => {
      const failed = await manager
        .createQueryBuilder()
        .update(Job)
        .set({
          status: JobStatus.Failed,
          errorMessage: WORKER_DELETED_MESSAGE,
          finishedAt: () => 'now()',
          logs: () => `logs || '\nFailed: ' || :message || '\n'`,
        })
        .where({ workerId: worker.id, status: In(ACTIVE_STATUSES) })
        .setParameter('message', WORKER_DELETED_MESSAGE)
        .execute();

      await manager.delete(Worker, { id: worker.id });

      return { failedJobs: failed.affected ?? 0 };
    });
  }

  // Hides a legacy worker's row (it reappears if that process keeps polling).
  async forgetLegacy(userId: number, name: string): Promise<void> {
    await this.heartbeats.forget(userId, name);
  }

  // Called on every worker request that proves it is alive.
  async touch(workerId: number): Promise<void> {
    await touchWorker(this.workers, workerId);
  }

  // The tunnel link this worker should run with. From the VPN page the link is built from the panel; if that fails and no earlier
  // link exists the whole settings fetch fails, so the worker keeps its last settings (and tunnel) instead of dropping the VPN.
  private async vpnLinksOf(worker: Worker): Promise<string[]> {
    const source = worker.vpnSource ?? 'link';

    if (source === 'none') return [];

    if (source === 'link') {
      const own = worker.vpnLink ?? null;

      if (!own) return [];
      if (!isSubscriptionUrl(own)) return [own];

      try {
        return await this.vpnLinks.resolveSubscriptionMany(own);
      } catch (error) {
        throw new ServiceUnavailableException(
          `VPN: не удалось получить ссылку из подписки (${error instanceof Error ? error.message : 'ошибка'})`,
        );
      }
    }

    if (source === 'connection' && worker.vpnConnectionId === null) {
      return [];
    }

    try {
      return await this.vpnLinks.resolveMany(
        source === 'active' ? 'active' : (worker.vpnConnectionId as number),
      );
    } catch (error) {
      if (error instanceof NotFoundException && source === 'active') {
        return [];
      }

      throw new ServiceUnavailableException(
        `VPN: не удалось получить ссылку из модуля VPN (${error instanceof Error ? error.message : 'ошибка'})`,
      );
    }
  }

  async configFor(
    workerId: number,
    reportedVersion?: string,
  ): Promise<WorkerConfigResponseDto> {
    const worker = await this.workers.findOneBy({ id: workerId });

    if (!worker) {
      throw new UnauthorizedException('Invalid or revoked worker key');
    }

    // Only an enrolment used to record the version, so an upgraded worker kept showing its old one; what decides which jobs it
    // may be given (a custom model needs a newer worker) has to be what is running now.
    const version = reportedVersion?.trim();
    const updateVersion =
      version && /^[\w.+-]{1,50}$/.test(version) && version !== worker.version
        ? version
        : null;

    // The touch, the version update and the VPN resolution do not depend on each other: run them together.
    const [, , { vpnLinks, vpnStandbyLinks }] = await Promise.all([
      touchWorker(this.workers, worker.id, worker.lastSeenAt),
      updateVersion
        ? this.workers.update({ id: worker.id }, { version: updateVersion })
        : Promise.resolve(),
      (async () => {
        const links = await this.vpnLinksOf(worker);
        const standby =
          worker.vpnSource === 'active' && links.length > 0
            ? await this.vpnLinks.resolveStandby(links).catch(() => [])
            : [];

        return { vpnLinks: links, vpnStandbyLinks: standby };
      })(),
    ]);

    return {
      id: worker.id,
      name: worker.name,
      enabled: worker.enabled,
      models: worker.models,
      pollIntervalSec: worker.pollIntervalSec,
      jobTimeoutSec: worker.jobTimeoutSec,
      proxyUrl: worker.proxyUrl,
      chatEnabled: worker.chatEnabled,
      jobsEnabled: worker.jobsEnabled,
      // The first link stays in vpnLink for a worker that predates the pool; a newer one balances over vpnLinks.
      vpnLink: vpnLinks[0] ?? null,
      vpnLinks,
      vpnStandbyLinks,
      limitsRefreshMin: worker.limitsRefreshMin ?? 0,
      limitsRefreshRequestedAt: worker.limitsRefreshRequestedAt ?? null,
      limitProbe: null,
      keyProbes: [],
      capabilities: worker.capabilities ?? [],
    };
  }

  // The worker's own settings fetch. A personal API key has no worker behind it (a legacy worker keeps using its
  // environment), so it gets a clear refusal rather than someone else's settings.
  async configForPrincipal(
    principal: {
      id: number;
      workerId?: number;
    },
    reportedVersion?: string,
  ): Promise<WorkerConfigResponseDto> {
    if (principal.workerId === undefined) {
      throw new UnauthorizedException('This call needs a worker key');
    }

    return this.configFor(principal.workerId, reportedVersion);
  }

  // May this worker take a chat turn right now? Also counts as a sign of life.
  async mayTakeChatTurn(workerId: number): Promise<boolean> {
    const worker = await this.workers.findOneBy({ id: workerId });

    if (!worker) return false;

    await touchWorker(this.workers, worker.id, worker.lastSeenAt);

    return worker.enabled && worker.chatEnabled;
  }

  async findById(workerId: number): Promise<Worker | null> {
    return this.workers.findOneBy({ id: workerId });
  }
}
