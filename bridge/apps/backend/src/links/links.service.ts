import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';

import { VpnConnectionsService } from '../vpn/vpn-connections.service';
import { VpnLinkResolver } from '../vpn/vpn-link-resolver.service';
import { parseVlessParams } from '../worker/vless-link';
import { Worker } from '../worker/entities/worker.entity';
import { E2eResultDto, LinkProbeResultDto } from './dto/link-probe.dto';
import { isE2eKey } from './e2e';
import { LinkProbe } from './entities/link-probe.entity';
import { probeChannel } from './link-probe';
import { assessChannels, Channel, ChannelsView } from './links';
import { LinksAlertsService } from './links-alerts.service';
import { LeaderOnly } from '../leader/leader-only.decorator';

// The vantage point bridge's own probes are filed under.
export const BRIDGE_VANTAGE = 'bridge';
export const PROBE_EVERY_MS = 60_000;
const PROBE_CONCURRENCY = 4;
const RETENTION_MS = 7 * 24 * 60 * 60_000;

@Injectable()
export class LinksService {
  private readonly logger = new Logger(LinksService.name);
  private probing = false;

  constructor(
    @InjectRepository(LinkProbe)
    private readonly probes: Repository<LinkProbe>,
    private readonly connections: VpnConnectionsService,
    private readonly links: VpnLinkResolver,
    private readonly alerts: LinksAlertsService,
    @InjectRepository(Worker)
    private readonly workers: Repository<Worker>,
  ) {}

  // Every host:port a link of any connection points at, named after its connection (numbered when its pool has several links). A
  // connection that cannot be read now is left out, like in a device profile; the same host:port under two names is one channel.
  // Answered from the resolver's cache and never waits on a panel: every vantage point asks this each minute, and a down panel used to
  // cost a 10 s timeout per connection. A connection with no cached links yet appears on the next call, once its background refresh lands.
  async channels(): Promise<Channel[]> {
    const all = await this.connections.findAll();
    const ordered = [
      ...all.filter((c) => c.isActive),
      ...all.filter((c) => !c.isActive),
    ];
    const found = new Map<string, Channel>();

    for (const connection of ordered) {
      const pool = this.links.cachedLinks(connection);

      pool.forEach((link, index) => {
        try {
          const params = parseVlessParams(link);
          const key = `${params.host}:${params.port}`;

          if (!found.has(key)) {
            found.set(key, {
              key,
              name:
                pool.length > 1
                  ? `${connection.name}-${index + 1}`
                  : connection.name,
              host: params.host,
              port: params.port,
              sni: params.serverName,
            });
          }
        } catch {
          // a link the pool kept but that cannot be read: nothing to probe
        }
      });
    }

    return [...found.values()];
  }

  // A vantage point's latest probes, written with ONE statement: an upsert on the unique (vantage, channelKey). A result that
  // differs from the stored one restarts "since when" (changedAt); an equal one keeps it. Not read-then-save: that was a row-by-row
  // UPDATE/INSERT per channel in a transaction on every agent's every report, and two first reports of a new channel raced into the
  // unique index and turned the second into a 500.
  async ingest(
    vantage: string,
    results: LinkProbeResultDto[],
    now = new Date(),
  ): Promise<void> {
    if (results.length === 0) return;

    // ON CONFLICT cannot touch one row twice in a statement: a channel named twice in one report keeps its last entry.
    const latest = new Map<string, LinkProbeResultDto>();

    for (const entry of results) latest.set(entry.key, entry);

    const params: unknown[] = [];
    const tuples = [...latest.values()].map((entry) => {
      params.push(
        vantage,
        entry.key,
        entry.result,
        entry.tcpMs ?? null,
        entry.tlsMs ?? null,
        entry.detail ?? null,
        now,
        now,
      );
      const first = params.length - 7;
      const marks = Array.from({ length: 8 }, (_, i) => '$' + (first + i));

      return '(' + marks.join(', ') + ')';
    });

    await this.probes.query(
      `INSERT INTO "link_probes" ("vantage", "channelKey", "result", "tcpMs", "tlsMs", "detail", "probedAt", "changedAt")
       VALUES ${tuples.join(', ')}
       ON CONFLICT ("vantage", "channelKey") DO UPDATE SET
         "changedAt" = CASE WHEN "link_probes"."result" = EXCLUDED."result" THEN "link_probes"."changedAt" ELSE EXCLUDED."changedAt" END,
         "result" = EXCLUDED."result",
         "tcpMs" = EXCLUDED."tcpMs",
         "tlsMs" = EXCLUDED."tlsMs",
         "detail" = EXCLUDED."detail",
         "probedAt" = EXCLUDED."probedAt",
         "updatedAt" = now()`,
      params,
    );
  }

  // What a worker found out by making requests through its own tunnel. Filed under the worker's name (from its key, not from what it
  // says), and only the end-to-end keys are taken: a worker has no business writing the probes of a channel.
  async ingestWorker(
    workerId: number | undefined,
    results: E2eResultDto[],
    now = new Date(),
  ): Promise<void> {
    if (workerId === undefined) {
      throw new ForbiddenException(
        'only a worker added on the Worker page reports through-tunnel probes',
      );
    }

    const worker = await this.workers.findOneBy({ id: workerId });

    if (!worker) throw new ForbiddenException('unknown worker');

    await this.ingest(
      `worker:${worker.name}`,
      results.filter((entry) => isE2eKey(entry.key)) as LinkProbeResultDto[],
      now,
    );
  }

  // Bridge probing every channel itself: the vantage point that needs no agent, so the tile has something from the first minute.
  async probeFromBridge(): Promise<number> {
    const channels = await this.channels();
    const results: LinkProbeResultDto[] = [];
    const queue = [...channels];

    await Promise.all(
      Array.from(
        { length: Math.min(PROBE_CONCURRENCY, queue.length) },
        async () => {
          for (let channel = queue.shift(); channel; channel = queue.shift()) {
            const outcome = await probeChannel(channel);

            results.push({ key: channel.key, ...outcome });
          }
        },
      ),
    );

    await this.ingest(BRIDGE_VANTAGE, results);

    return results.length;
  }

  @Interval(PROBE_EVERY_MS)
  @LeaderOnly()
  async tick(): Promise<void> {
    if ((process.env.LINK_PROBES ?? '').toLowerCase() === 'off' || this.probing)
      return;

    this.probing = true;

    try {
      await this.probeFromBridge();
      // A place or worker that has not reported for a week is gone: its last probes are dropped, not shown as "not reporting" forever.
      await this.probes.delete({
        probedAt: LessThan(new Date(Date.now() - RETENTION_MS)),
      });
      // Judged on every probe round, with whatever the other vantage points have reported by now.
      await this.alerts.evaluate(await this.view());
    } catch (error) {
      this.logger.warn(
        `channel probe failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.probing = false;
    }
  }

  async view(now = new Date()): Promise<ChannelsView> {
    const [channels, rows] = await Promise.all([
      this.channels(),
      this.probes.find(),
    ]);

    return assessChannels(channels, rows, now);
  }
}
