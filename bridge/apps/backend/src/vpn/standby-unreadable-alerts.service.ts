import { Injectable, Logger, Optional } from '@nestjs/common';

import { AppLogService } from '../logs/app-log.service';
import { NotifyService } from '../telegram/notify.service';
import {
  cleanReason,
  readableAgainMessage,
  unreadableMessage,
} from './standby-unreadable';
import { VPN_ALERTS_OFF } from './vpn-status-alerts.service';
import { VpnConnectionsService } from './vpn-connections.service';

// A subscription that does not answer for this long is not a blip: told once, with what to do.
export const UNREADABLE_ALERT_AFTER_MS = 60 * 60_000;
// The database is asked about one connection this often, not on every failed attempt (an attempt is made about once a minute).
const CHECK_EVERY_MS = 5 * 60_000;

// A standby (or any connection read in the background) whose links cannot be read was only a throttled WARN in the log: an owner who does not
// read logs found out when the active link died and there was nothing behind it (2026-12-25: «gru» silent for hours). This pages once after an hour of
// continuous failure and once when it reads again. The «since» lives in the database — a release restarts the backend every half hour or so and a
// timer in memory would never reach the hour.
@Injectable()
export class StandbyUnreadableAlertsService {
  private readonly logger = new Logger(StandbyUnreadableAlertsService.name);
  private readonly lastCheckAt = new Map<number, number>();
  // Connections known to read fine since this process started (or since the last failure): a success then writes nothing.
  private readonly clean = new Set<number>();

  constructor(
    private readonly connections: VpnConnectionsService,
    @Optional() private readonly appLogs?: AppLogService,
    @Optional() private readonly notifier?: NotifyService,
  ) {}

  recordFailure(
    connection: { id: number; name: string },
    role: 'standby' | 'other',
    error: unknown,
  ): void {
    this.clean.delete(connection.id);

    const now = Date.now();

    if (now - (this.lastCheckAt.get(connection.id) ?? 0) < CHECK_EVERY_MS) {
      return;
    }

    this.lastCheckAt.set(connection.id, now);
    void this.handleFailure(connection, role, error);
  }

  recordSuccess(id: number): void {
    if (this.clean.has(id)) return;

    this.clean.add(id);
    this.lastCheckAt.delete(id);
    void this.handleSuccess(id);
  }

  private async handleFailure(
    connection: { id: number; name: string },
    role: 'standby' | 'other',
    error: unknown,
  ): Promise<void> {
    try {
      await this.connections.markUnreadable(connection.id);

      if (
        !(await this.connections.claimUnreadableAlert(
          connection.id,
          UNREADABLE_ALERT_AFTER_MS,
        ))
      ) {
        return;
      }

      const reason = cleanReason(
        error instanceof Error ? error.message : String(error),
      );

      void this.appLogs?.record({
        level: 'warn',
        source: 'integration',
        event: 'vpn.unreadable',
        message: `VPN «${connection.name}» has not been readable for ${UNREADABLE_ALERT_AFTER_MS / 60_000} min: ${reason}`,
      });

      if (VPN_ALERTS_OFF()) return;

      // Not urgent: the active link still carries the traffic, so it may wait for the morning digest.
      await this.notifier?.send(
        unreadableMessage(
          connection.name,
          role,
          reason,
          UNREADABLE_ALERT_AFTER_MS,
        ),
      );
    } catch (err) {
      this.logger.warn(
        `VPN unreadable alert failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async handleSuccess(id: number): Promise<void> {
    try {
      const cleared = await this.connections.clearUnreadable(id);

      if (cleared?.wasAlerted && !VPN_ALERTS_OFF()) {
        await this.notifier?.send(readableAgainMessage(cleared.name));
      }
    } catch (err) {
      // Not remembered as clean: the next success tries again.
      this.clean.delete(id);
      this.logger.warn(
        `VPN readable-again check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
