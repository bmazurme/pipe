import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { readTxtAuthoritative, type TxtReader } from './dns-txt';
import {
  leaderGate,
  type LeaderTxt,
  mustStep,
  type OwnTerm,
  parseLeaderTxt,
} from './leader-state';
import { SITE_LEADER_ID, SiteLeader } from './site-leader.entity';

const CHECK_EVERY_MS = 15_000;
const DEFAULT_TXT_NAME = '_leader.ntlstl.dev';
const DEFAULT_NAMESERVERS = 'ns1.reg.ru,ns2.reg.ru';

export interface LeaderStatus {
  /** SITE_ID of this backend; `single` when none is set (one site, nothing to fence). */
  site: string;
  /** The term this database holds. */
  epoch: number;
  /** Is enforcement on (LEADER_ENFORCE=on)? Off: the state below is only reported, nothing is stopped. */
  enforce: boolean;
  /** Is this backend the leader — i.e. not fenced. */
  leader: boolean;
  /** Another site holds a higher epoch (true even with enforcement off: «it would have stopped»). */
  superseded: boolean;
  record: LeaderTxt | null;
  checkedAt: string | null;
  /** The last check could not read the record; the state above is the previous one. */
  unreadable: boolean;
}

// R8 (CLOUD-FIRST-PLAN §5.3): a site stops acting when the authoritative TXT record says another site took over with a higher epoch. Reading the record fails
// → nothing changes (a DNS outage must not stop a layer that works). With LEADER_ENFORCE off (the default until the switch-over drill) it only reports.
@Injectable()
export class LeaderService implements OnModuleInit {
  private readonly logger = new Logger(LeaderService.name);
  private own: OwnTerm;
  private record: LeaderTxt | null = null;
  private superseded = false;
  private checkedAt: Date | null = null;
  private unreadable = false;
  // Replaceable, so a test needs no network.
  readTxt: TxtReader = readTxtAuthoritative;

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(SiteLeader)
    private readonly terms: Repository<SiteLeader>,
  ) {
    this.own = { epoch: 0, site: this.site() };
  }

  async onModuleInit(): Promise<void> {
    await this.loadOwnTerm();
    await this.check();
  }

  site(): string {
    return this.config.get<string>('SITE_ID')?.trim() || 'single';
  }

  enforce(): boolean {
    return this.config.get<string>('LEADER_ENFORCE')?.trim() === 'on';
  }

  status(): LeaderStatus {
    return {
      site: this.own.site,
      epoch: this.own.epoch,
      enforce: this.enforce(),
      leader: leaderGate.allowed(),
      superseded: this.superseded,
      record: this.record,
      checkedAt: this.checkedAt ? this.checkedAt.toISOString() : null,
      unreadable: this.unreadable,
    };
  }

  // This site's own term: the row is created on first start (epoch 1) and never rewritten here — `promote` owns changes.
  async loadOwnTerm(): Promise<void> {
    try {
      let row = await this.terms.findOneBy({ id: SITE_LEADER_ID });

      if (!row) {
        row = await this.terms.save({
          id: SITE_LEADER_ID,
          epoch: 1,
          site: this.site(),
        } as SiteLeader);
      }

      // The site is what this process was told it is (SITE_ID); the row supplies only the term. A row made before SITE_ID was set (or by
      // another site's term) must not rename the site the watchers and the record are compared with.
      const configured = this.config.get<string>('SITE_ID')?.trim();

      if (configured && row.site !== configured && row.site !== 'single') {
        this.logger.warn(
          `The term row says site ${row.site}, SITE_ID says ${configured}: the epoch ${row.epoch} is taken from the row, the site from SITE_ID.`,
        );
      }

      this.own = { epoch: row.epoch, site: configured || row.site };
    } catch (error) {
      // A read-only standby cannot insert; its backend does not run anyway. Keep what we have.
      this.logger.warn(`Own term not read: ${(error as Error).message}`);
    }
  }

  // Not gated by LeaderOnly: this is the check that decides it.
  @Interval(CHECK_EVERY_MS)
  async check(): Promise<void> {
    try {
      await this.loadOwnTerm();

      const name =
        this.config.get<string>('LEADER_TXT_NAME')?.trim() || DEFAULT_TXT_NAME;
      const servers = (
        this.config.get<string>('LEADER_DNS_SERVERS') || DEFAULT_NAMESERVERS
      )
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const lines = await this.readTxt(name, servers);

      this.checkedAt = new Date();

      if (lines === null) {
        // Nobody answered: no verdict, the state stays as it was.
        this.unreadable = true;

        return;
      }

      this.unreadable = false;
      // The highest epoch among the records wins (a half-finished flip can leave two for a moment).
      const records = lines
        .map(parseLeaderTxt)
        .filter((item): item is LeaderTxt => item !== null)
        .sort((a, b) => b.epoch - a.epoch);

      this.record = records[0] ?? null;

      const superseded = mustStep(this.own, this.record);
      const wasAllowed = leaderGate.allowed();

      this.superseded = superseded;

      if (this.enforce()) leaderGate.setFenced(superseded);
      else leaderGate.setFenced(false);

      if (superseded && wasAllowed && this.enforce()) {
        this.logger.error(
          `Site ${this.own.site} (epoch ${this.own.epoch}) was replaced by ${this.record?.site} (epoch ${this.record?.epoch}): the schedulers and the Telegram poll stop, requests that change anything get 503.`,
        );
      } else if (superseded && !this.enforce()) {
        this.logger.warn(
          `Site ${this.own.site} would stop now (${this.record?.site} holds epoch ${this.record?.epoch} > ${this.own.epoch}), but LEADER_ENFORCE is off.`,
        );
      } else if (!superseded && !wasAllowed) {
        this.logger.log(
          'The record no longer supersedes this site: acting again.',
        );
      }
    } catch (error) {
      this.unreadable = true;
      this.logger.warn(`Leader check failed: ${(error as Error).message}`);
    }
  }
}
