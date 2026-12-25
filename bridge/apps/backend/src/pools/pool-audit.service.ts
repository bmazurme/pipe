import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { BoardMetricsService } from '../boards/board-metrics.service';
import { CloudReport } from '../boards/entities/cloud-report.entity';
import { LeaderOnly } from '../leader/leader-only.decorator';
import { ReminderMarker } from '../reports-release/entities/reminder-marker.entity';
import { AlertFallbackService } from '../telegram/alert-fallback.service';
import { NotifyService } from '../telegram/notify.service';
import { TelegramService } from '../telegram/telegram.service';
import { VpnConnection } from '../vpn/entities/vpn-connection.entity';
import { ClaudeCredential } from '../worker/entities/claude-credential.entity';
import { CodexCredential } from '../worker/entities/codex-credential.entity';
import { ProviderCredential } from '../worker/entities/provider-credential.entity';
import { Worker } from '../worker/entities/worker.entity';
import { probeNote, probeUsable } from '../worker/provider-key-probe';
import { isWorkerOnline } from '../worker/worker-online';
import {
  assessPool,
  duePools,
  markerKey,
  type PoolAssessment,
  type PoolInput,
  type PoolMember,
  poolsMessage,
  type PoolsVerdict,
  verdictOf,
} from './pool-audit';

const EVERY_MS = 60 * 60_000;
// The boards' agents report every minute; the VM's agent about as often. Silent for longer than this is not «in line».
const BOARD_FRESH_MS = 5 * 60_000;
const VM_FRESH_MS = 15 * 60_000;

export interface PoolsView {
  verdict: PoolsVerdict;
  checkedAt: string;
  pools: PoolAssessment[];
}

const PROVIDER_TITLES: Record<string, string> = {
  gpt: 'GPT',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  custom: 'Свой сервер (custom)',
};

// The first of the owner's standing requirements, checked from the inside: for each dependency bridge itself knows about, how many interchangeable
// members there are and how many of them can take work now. It reads what is stored (tokens, keys, workers, links) and what the agents last
// reported (the boards, the VM); a pool it cannot read is «unknown», never silently fine. Once an hour, on the leader, the problems that are due
// are said in ONE Telegram message with the exact steps to add a second member; what was said and when lives in the database (reminder_markers).
// POOL_AUDIT=off silences the message (the Dashboard still shows the pools).
@Injectable()
export class PoolAuditService {
  private readonly logger = new Logger(PoolAuditService.name);
  private running = false;

  constructor(
    @InjectRepository(ClaudeCredential)
    private readonly claude: Repository<ClaudeCredential>,
    @InjectRepository(CodexCredential)
    private readonly codex: Repository<CodexCredential>,
    @InjectRepository(ProviderCredential)
    private readonly providers: Repository<ProviderCredential>,
    @InjectRepository(Worker)
    private readonly workers: Repository<Worker>,
    @InjectRepository(VpnConnection)
    private readonly vpn: Repository<VpnConnection>,
    @InjectRepository(CloudReport)
    private readonly cloud: Repository<CloudReport>,
    @InjectRepository(ReminderMarker)
    private readonly markers: Repository<ReminderMarker>,
    private readonly notifier: NotifyService,
    private readonly telegram: TelegramService,
    @Optional() private readonly metrics?: BoardMetricsService,
    @Optional() private readonly fallback?: AlertFallbackService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async view(now = new Date()): Promise<PoolsView> {
    const pools = (await this.inputs(now)).map(assessPool);

    return { verdict: verdictOf(pools), checkedAt: now.toISOString(), pools };
  }

  @Interval(EVERY_MS)
  @LeaderOnly()
  async sweep(now = new Date()): Promise<number> {
    if (this.running) return 0;
    if (this.config?.get<string>('POOL_AUDIT')?.toLowerCase() === 'off')
      return 0;

    this.running = true;

    try {
      const { pools } = await this.view(now);
      const sentAt = new Map(
        (await this.markers.find()).map((row) => [row.key, row.at]),
      );
      const due = duePools(pools, sentAt, now);

      if (due.length === 0) return 0;

      // Marked first: a failing send is not retried every hour for ever.
      for (const pool of due)
        await this.markers.upsert({ key: markerKey(pool), at: now }, ['key']);

      const message = poolsMessage(due);

      return (await this.notifier.send(message.text, {
        urgent: message.urgent,
      }))
        ? due.length
        : 0;
    } catch (error) {
      this.logger.warn(
        `Pool audit failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return 0;
    } finally {
      this.running = false;
    }
  }

  // Every collector answers for itself: one that fails makes its own pool «unknown» and nothing else.
  private async inputs(now: Date): Promise<PoolInput[]> {
    const [claude, codex, providers, workers, vpn, sites, alerts] =
      await Promise.all([
        this.safe(() => this.claude.find({ order: { id: 'ASC' } })),
        this.safe(() => this.codex.find({ order: { id: 'ASC' } })),
        this.safe(() => this.providers.find({ order: { id: 'ASC' } })),
        this.safe(() => this.workers.find({ order: { id: 'ASC' } })),
        this.safe(() => this.vpn.find({ order: { id: 'ASC' } })),
        this.safe(() => this.siteMembers(now)),
        this.safe(() => this.alertMembers()),
      ]);
    const pools: PoolInput[] = [];

    pools.push({
      id: 'models',
      title: 'Модели (провайдеры)',
      purpose:
        'кто отвечает на задачи и чат, если один провайдер заблокирован, не оплачен или упёрся в лимит',
      members:
        claude && codex && providers
          ? this.providerMembers(claude, codex, providers)
          : null,
      fix: 'Worker → «Ключи и подключения»: добавьте второго провайдера — API-ключ DeepSeek/Qwen («API-ключи моделей») или вход Codex («Codex (подписка ChatGPT)»).',
    });

    pools.push({
      id: 'claude-tokens',
      title: 'Токены Claude',
      purpose: 'задачи и чат на Claude',
      members: claude
        ? claude.map((row) => ({
            name: row.name,
            usable: row.authFailedAt === null,
            note: 'Anthropic его больше не принимает',
          }))
        : null,
      fix: 'Worker → «Ключи и подключения» → «Claude-токены»: добавьте токен второго аккаунта или плана (на Mac: claude setup-token). Нерабочий токен замените.',
    });

    pools.push({
      id: 'codex-signins',
      title: 'Входы Codex (ChatGPT)',
      purpose: 'задачи на плане ChatGPT',
      optional: true,
      members: codex
        ? codex.map((row) => ({
            name: row.name,
            usable: row.authFailedAt === null,
            note: row.authFailedReason ?? 'вход не принимается',
          }))
        : null,
      fix: 'Worker → «Ключи и подключения» → «Codex (подписка ChatGPT)»: загрузите auth.json ещё одного аккаунта (codex login на другом аккаунте). Один вход нельзя делить между запусками одновременно.',
    });

    for (const provider of ['deepseek', 'qwen', 'custom']) {
      pools.push({
        id: `keys-${provider}`,
        title: `Ключи ${PROVIDER_TITLES[provider]}`,
        purpose: 'запросы к этому провайдеру',
        optional: true,
        members: providers
          ? providers
              .filter((row) => row.provider === provider)
              .map((row) => ({
                name: row.name,
                usable: probeUsable(row.probeStatus),
                note: probeNote(row.probeStatus, row.probeNote),
              }))
          : null,
        fix: `Worker → «Ключи и подключения» → «API-ключи моделей»: добавьте второй ключ ${PROVIDER_TITLES[provider]} (другой аккаунт или проект), чтобы лимит одного не останавливал запросы. Ключ, который воркер проверил и провайдер не принял (или на нём нет денег), замените.`,
      });
    }

    pools.push({
      id: 'workers',
      title: 'Воркеры',
      purpose: 'кто берёт задачи и ходы чата',
      members: workers
        ? workers.map((row) => this.workerMember(row, now))
        : null,
      fix: "Worker → вкладка «Worker'ы» → добавить: код подключения, затем на другой машине (не там, где уже работает воркер) worker/README.md. Лучше на другой площадке.",
    });

    pools.push({
      id: 'vpn',
      title: 'VPN-связи',
      purpose: 'выход воркеров к заблокированным API',
      optional: true,
      members: vpn
        ? vpn
            .filter((row) => row.isActive || row.standby)
            .map((row) => ({ name: row.name, usable: true }))
        : null,
      fix: 'VPN → добавьте второе подключение (другой сервер) и отметьте его «Резерв»; клиент переключится, когда рабочее перестанет отвечать.',
    });

    pools.push({
      id: 'sites',
      title: 'Площадки',
      purpose: 'где может работать bridge, если одна площадка выпала',
      members: sites,
      fix: 'Поднимите вторую площадку: облачная VM и домашний кластер должны отчитываться агентами (infra/cloudagent, infra/boardagent); переезд — infra/failover/README.md.',
    });

    pools.push({
      id: 'alert-channels',
      title: 'Каналы оповещения',
      purpose: 'как до вас дойдёт тревога, если Telegram недоступен',
      members: alerts,
      fix: 'Задайте запасной канал в окружении bridge: ALERT_WEBHOOK_URL (ntfy) или ALERT_SMTP_URL + ALERT_EMAIL_TO; затем проверьте, что сообщение приходит.',
    });

    return pools;
  }

  private providerMembers(
    claude: ClaudeCredential[],
    codex: CodexCredential[],
    providers: ProviderCredential[],
  ): PoolMember[] {
    const members: PoolMember[] = [];
    const add = (name: string, rows: { usable: boolean }[]) => {
      if (rows.length > 0)
        members.push({
          name,
          usable: rows.some((row) => row.usable),
          note: 'нет рабочего ключа',
        });
    };

    add(
      'Claude',
      claude.map((row) => ({ usable: row.authFailedAt === null })),
    );
    add(
      'Codex (ChatGPT)',
      codex.map((row) => ({ usable: row.authFailedAt === null })),
    );

    for (const provider of ['deepseek', 'qwen', 'custom']) {
      add(
        PROVIDER_TITLES[provider],
        providers
          .filter((row) => row.provider === provider)
          .map((row) => ({ usable: probeUsable(row.probeStatus) })),
      );
    }

    return members;
  }

  private workerMember(worker: Worker, now: Date): PoolMember {
    if (worker.keyHash === null)
      return { name: worker.name, usable: false, note: 'ещё не подключён' };
    if (!worker.enabled)
      return { name: worker.name, usable: false, note: 'приостановлен' };
    // a «chat only» worker answers chat but takes no job: it is not a member of the pool that runs jobs
    if (worker.jobsEnabled === false)
      return { name: worker.name, usable: false, note: 'только чат' };
    if (!isWorkerOnline(worker.lastSeenAt, now.getTime()))
      return { name: worker.name, usable: false, note: 'не выходит на связь' };

    return { name: worker.name, usable: true };
  }

  // Two sites, not five boards: the cloud VM and the home cluster each count once, and a site is usable when its agents have reported lately.
  private async siteMembers(now: Date): Promise<PoolMember[]> {
    const reports = await this.cloud.find();
    const vmAt = reports.reduce<number>(
      (latest, row) => Math.max(latest, row.reportedAt.getTime()),
      0,
    );
    const seen = this.metrics
      ? await this.metrics.lastSeen()
      : new Map<string, Date>();
    const boardAt = [...seen.values()].reduce<number>(
      (latest, at) => Math.max(latest, at.getTime()),
      0,
    );

    return [
      {
        name: 'облачная VM',
        usable: vmAt > 0 && now.getTime() - vmAt <= VM_FRESH_MS,
        note: vmAt > 0 ? 'агент давно не отчитывался' : 'агент не отчитывался',
      },
      {
        name: 'домашний кластер',
        usable: boardAt > 0 && now.getTime() - boardAt <= BOARD_FRESH_MS,
        note:
          boardAt > 0 ? 'платы давно не отчитывались' : 'платы не отчитывались',
      },
    ];
  }

  private alertMembers(): PoolMember[] {
    const members: PoolMember[] = [
      {
        name: 'Telegram',
        usable: this.telegram.isConfigured(),
        note: 'бот не настроен (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID)',
      },
    ];

    for (const channel of this.fallback?.channels() ?? []) {
      members.push({
        name: `${channel.name}: ${channel.target}`,
        usable: true,
      });
    }

    return members;
  }

  private async safe<T>(read: () => Promise<T> | T): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      this.logger.warn(
        `Pool audit could not read a pool: ${error instanceof Error ? error.message : String(error)}`,
      );

      return null;
    }
  }
}
