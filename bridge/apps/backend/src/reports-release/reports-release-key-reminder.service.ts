import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import { NotifyService } from '../telegram/notify.service';
import { ReminderMarker } from './entities/reminder-marker.entity';
import {
  dueReminders,
  type ReminderKind,
  type ReminderState,
} from './key-reminder';
import { ReportsReleaseService } from './reports-release.service';

const EVERY_MS = 60 * 60_000;
const PREFIX = 'reports-release-key:';
const SEEN_ENABLED = `${PREFIX}seen-enabled`;
const KINDS: ReminderKind[] = ['backup', 'invalid', 'vanished'];

// Looks after the keys that sign reports releases: once a quarter reminds the owner to keep the private halves in a password manager (bridge cannot see
// one, so it says it with the exact commands), and at once says the two things it CAN see — a key that does not read, and signing that was on and is
// now off (typically after a move to another site without the secret, when reports would start refusing unsigned releases). What was said and when
// lives in the database, so a deploy neither repeats a message nor postpones a due one. REPORTS_RELEASE_KEY_REMINDER=off silences the routine one.
@Injectable()
export class ReportsReleaseKeyReminderService {
  private readonly logger = new Logger(ReportsReleaseKeyReminderService.name);
  private running = false;

  constructor(
    private readonly releases: ReportsReleaseService,
    @InjectRepository(ReminderMarker)
    private readonly markers: Repository<ReminderMarker>,
    private readonly notifier: NotifyService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  @Interval(EVERY_MS)
  @LeaderOnly()
  async sweep(now = new Date()): Promise<number> {
    if (this.running) return 0;

    this.running = true;

    try {
      const status = this.releases.getSigningStatus();
      const rows = await this.markers.find();
      const at = new Map(rows.map((row) => [row.key, row.at]));
      const state: ReminderState = {
        sentAt: {},
        seenEnabled: at.has(SEEN_ENABLED),
      };

      for (const kind of KINDS) {
        const last = at.get(`${PREFIX}${kind}`);

        if (last) state.sentAt[kind] = last;
      }

      // Remembered, so «it was on and now it is off» can be told after a restart or a move to another site.
      if (status.enabled && !state.seenEnabled)
        await this.mark(SEEN_ENABLED, now);

      const routineOff =
        this.config
          ?.get<string>('REPORTS_RELEASE_KEY_REMINDER')
          ?.toLowerCase() === 'off';
      let sent = 0;

      for (const reminder of dueReminders(status, state, now)) {
        if (reminder.kind === 'backup' && routineOff) continue;

        // Marked first: a failing send is not retried every hour for ever.
        await this.mark(`${PREFIX}${reminder.kind}`, now);

        if (
          await this.notifier.send(reminder.text, { urgent: reminder.urgent })
        ) {
          sent += 1;
        }
      }

      return sent;
    } catch (error) {
      this.logger.warn(
        `Signing key reminder failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return 0;
    } finally {
      this.running = false;
    }
  }

  private async mark(key: string, at: Date): Promise<void> {
    await this.markers.upsert({ key, at }, ['key']);
  }
}
