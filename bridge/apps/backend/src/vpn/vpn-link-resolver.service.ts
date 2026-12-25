import { Injectable, Logger, Optional } from '@nestjs/common';

import { StandbyUnreadableAlertsService } from './standby-unreadable-alerts.service';
import { MAX_POOL_LINKS, SubscriptionService } from './subscription.service';
import { VpnConnectionsService } from './vpn-connections.service';
import { VpnService } from './vpn.service';

// Workers fetch their settings before every poll (every few seconds), so the link built from a panel is reused for a
// minute rather than asking the panel each time.
export const LINK_TTL_MS = 60_000;
// A pooled connection that keeps failing is mentioned in the log this often, not on every settings fetch.
const SKIPPED_WARN_EVERY_MS = 10 * 60_000;

interface CachedLinks {
  links: string[];
  at: number;
}

// Builds the vless:// link a worker's tunnel runs with from a connection of the VPN page. The panel is a separate
// server that may be down for a while: a failed refresh keeps handing out the last link that worked (the tunnel
// itself is usually fine), and only a link nobody ever built is an error.
@Injectable()
export class VpnLinkResolver {
  private readonly logger = new Logger(VpnLinkResolver.name);
  private readonly skippedWarnedAt = new Map<number, number>();
  private readonly cache = new Map<number, CachedLinks>();
  private readonly subscriptionCache = new Map<string, CachedLinks>();
  private readonly subscriptionFailedAt = new Map<
    string,
    { at: number; error: unknown }
  >();
  private readonly subscriptionInFlight = new Map<string, Promise<string[]>>();
  private readonly failedAt = new Map<number, { at: number; error: unknown }>();
  private readonly inFlight = new Map<number, Promise<string[]>>();

  constructor(
    private readonly connections: VpnConnectionsService,
    private readonly vpn: VpnService,
    private readonly subscriptions: SubscriptionService,
    @Optional() private readonly unreadable?: StandbyUnreadableAlertsService,
  ) {}

  // The first link of the pool — what a single-link consumer takes.
  async resolve(target: number | 'active'): Promise<string> {
    return (await this.resolveMany(target))[0];
  }

  // 'active' follows the VPN page's active connection; a number is that connection. All the links a tunnel can balance over.
  async resolveMany(target: number | 'active'): Promise<string[]> {
    const id =
      target === 'active' ? (await this.connections.getActive()).id : target;

    return this.linksOf(id);
  }

  // The links of the connections marked «Резерв»: a COLD standby behind the active connection's links — a tunnel keeps them out of its
  // balancing and sends nothing through them until every active link is dead (see buildXrayConfig). A links already in the main pool is not
  // repeated, and a standby connection that cannot be read is skipped with a throttled warning — a spare must never break the main path.
  async resolveStandby(primary: string[] = []): Promise<string[]> {
    const taken = new Set(primary);
    const links: string[] = [];

    // Never waits on a panel: a standby with no cached links yet is refreshed behind the call and picked up by the next one.
    for (const connection of await this.connections.findStandby()) {
      for (const link of this.cachedLinks(connection, 'a standby')) {
        if (!taken.has(link)) {
          taken.add(link);
          links.push(link);
        }
      }
    }

    return links.slice(0, MAX_POOL_LINKS);
  }

  // The cached links of a connection (fresh or stale), or [] if none yet — never waits on a panel. A stale or missing entry starts a
  // background refresh (shared via inFlight, not again within a TTL of the last failure); a failed one is mentioned with a throttled
  // warning that says what the connection was being read for (`role`: «a standby», «a link-probe channel source»).
  cachedLinks(
    connection: { id: number; name: string },
    role = 'a link-probe channel source',
  ): string[] {
    const { id } = connection;
    const cached = this.cache.get(id);

    if (cached && Date.now() - cached.at < LINK_TTL_MS) return cached.links;

    const failed = this.failedAt.get(id);

    if (!failed || Date.now() - failed.at >= LINK_TTL_MS) {
      this.refreshInBackground(id).catch((error: unknown) => {
        // An hour of this pages the owner (once); the log line below is throttled and easy to miss.
        this.unreadable?.recordFailure(
          connection,
          role === 'a standby' ? 'standby' : 'other',
          error,
        );

        const last = this.skippedWarnedAt.get(id) ?? 0;

        if (Date.now() - last >= SKIPPED_WARN_EVERY_MS) {
          this.skippedWarnedAt.set(id, Date.now());
          this.logger.warn(
            `VPN «${connection.name}» is ${role} but its links could not be read, skipped: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      });
    }

    return cached?.links ?? [];
  }

  private async linksOf(id: number): Promise<string[]> {
    const cached = this.cache.get(id);

    if (cached && Date.now() - cached.at < LINK_TTL_MS) return cached.links;

    if (cached) {
      // Stale-while-revalidate: a down panel must not stall a settings fetch, so hand out the old link at once and
      // refresh behind it, but not again until a TTL has passed since the last failure.
      const failed = this.failedAt.get(id);

      if (!failed || Date.now() - failed.at >= LINK_TTL_MS) {
        this.refreshInBackground(id).catch(() => undefined);
      }

      return cached.links;
    }

    // Never resolved: a panel that is down must not be asked on every call (each wait is a 10 s timeout), so within
    // a TTL of the last failure rethrow that failure instead.
    const failed = this.failedAt.get(id);

    if (failed && Date.now() - failed.at < LINK_TTL_MS) throw failed.error;

    return this.refreshInBackground(id);
  }

  // A worker whose own VPN field holds a subscription link (https://…): the first usable vless:// link on it, cached for a minute
  // like a panel's, and kept at its last good value while the provider is down.
  async resolveSubscription(url: string): Promise<string> {
    return (await this.resolveSubscriptionMany(url))[0];
  }

  async resolveSubscriptionMany(url: string): Promise<string[]> {
    const cached = this.subscriptionCache.get(url);

    if (cached && Date.now() - cached.at < LINK_TTL_MS) return cached.links;

    // Same stale-while-revalidate, failure backoff and shared download as a panel's links, keyed by URL.
    const failed = this.subscriptionFailedAt.get(url);
    const backingOff = !!failed && Date.now() - failed.at < LINK_TTL_MS;

    if (cached) {
      if (!backingOff) this.refreshSubscription(url).catch(() => undefined);

      return cached.links;
    }

    if (failed && backingOff) throw failed.error;

    return this.refreshSubscription(url);
  }

  // Whether a link can be used at all, asked fresh — what saving a worker's VPN field checks.
  async checkSubscription(url: string): Promise<void> {
    await this.subscriptions.resolve(url, 'подписка');
  }

  private refreshSubscription(url: string): Promise<string[]> {
    const running = this.subscriptionInFlight.get(url);

    if (running) return running;

    const request = this.subscriptions
      .resolve(url, 'подписка')
      .then(({ links }) => {
        const pool = links.slice(0, MAX_POOL_LINKS);

        this.subscriptionCache.set(url, { links: pool, at: Date.now() });
        this.subscriptionFailedAt.delete(url);

        return pool;
      })
      .catch((error: unknown) => {
        this.subscriptionFailedAt.set(url, { at: Date.now(), error });

        throw error;
      })
      .finally(() => this.subscriptionInFlight.delete(url));

    this.subscriptionInFlight.set(url, request);

    return request;
  }

  private async refreshInBackground(id: number): Promise<string[]> {
    try {
      const links = await this.refresh(id);

      this.cache.set(id, { links, at: Date.now() });
      this.failedAt.delete(id);
      this.unreadable?.recordSuccess(id);

      return links;
    } catch (error) {
      this.failedAt.set(id, { at: Date.now(), error });

      throw error;
    }
  }

  private refresh(id: number): Promise<string[]> {
    const running = this.inFlight.get(id);

    if (running) return running;

    const request = this.vpn
      .getConnectionLinks(id)
      .finally(() => this.inFlight.delete(id));

    this.inFlight.set(id, request);

    return request;
  }
}
