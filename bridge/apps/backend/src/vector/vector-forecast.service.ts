import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';

import { HabrArticle } from '../habr/entities/habr-article.entity';
import { LeaderOnly } from '../leader/leader-only.decorator';
import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
} from '../loop/telegram-callbacks';
import { NotifyService } from '../telegram/notify.service';
import { TelegramService } from '../telegram/telegram.service';
import { DIRECTIONS, DIRECTIONS_VERSION, findDirection } from './directions';
import { VectorForecast } from './entities/vector-forecast.entity';
import { VectorSignal } from './entities/vector-signal.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { VectorSnapshot } from './entities/vector-snapshot.entity';
import { VectorSource } from './entities/vector-source.entity';
import { type ForecastLine, directionsText } from './forecast-text';
import {
  type CandidateDigest,
  type Scenario,
  type ScenarioInput,
  scenarioKey,
  templateScenario,
} from './forecast-llm';
import { rankFor } from './forecast';
import { interestKeyboard, interestText, toggleInterest } from './interests';
import {
  type HabrCounter,
  type SignalSource,
  githubTopicsSource,
  habrSource,
} from './signal-sources';
import { HORIZONS, type Horizon, demandByDirection } from './signals';
import { findSkill } from './taxonomy';
import { VectorForecastLlmService } from './vector-forecast-llm.service';
import { VectorProfileService } from './vector-profile.service';
import { VectorService } from './vector.service';

const CHECK_EVERY_MS = 60 * 60_000;
const SIGNALS_EVERY_MS = 7 * 24 * 60 * 60_000;
const FORECAST_EVERY_MS = 30 * 24 * 60 * 60_000;
const SIGNALS_MIN_GAP_MS = 24 * 60 * 60_000;
const HISTORY_DAYS = 150;
const KEEP_PER_HORIZON = 5;
const SCENARIO_CANDIDATES = 3;

export interface SignalsResult {
  key: string;
  ok: boolean;
  error?: string;
}

interface ScenarioPayload {
  gaps: Array<{ skillId: string; have: number; need: number }>;
  unknown: string[];
  sources: string[];
  scenario: Scenario | null;
  interested?: boolean;
}

// Directions for the next 1, 2 and 3 years (VECTOR-PLAN.md, stage 3). The ranking is arithmetic over the profile and the demand readings (gap.ts, signals.ts,
// forecast.ts); a model from the pool only writes the scenarios on top and gives its own probabilities, and when none answers the rules' template is shown. Demand is read from two independent
// sources (GitHub topics, Habr's collected articles) — one that fails is named and costs only its share. Signals are collected once a week, the forecast once a
// month, by the leader; both marks are in the database. Nothing here sends anything outside except the model prompts, which carry skill names and levels, never evidence.
@Injectable()
export class VectorForecastService implements OnModuleInit {
  private readonly logger = new Logger(VectorForecastService.name);
  private running = false;

  constructor(
    private readonly vector: VectorService,
    private readonly profile: VectorProfileService,
    private readonly llm: VectorForecastLlmService,
    @InjectRepository(VectorSkill)
    private readonly skills: Repository<VectorSkill>,
    @InjectRepository(VectorSnapshot)
    private readonly snapshots: Repository<VectorSnapshot>,
    @InjectRepository(VectorSignal)
    private readonly signals: Repository<VectorSignal>,
    @InjectRepository(VectorForecast)
    private readonly forecasts: Repository<VectorForecast>,
    @InjectRepository(VectorSource)
    private readonly sources: Repository<VectorSource>,
    @InjectRepository(HabrArticle)
    private readonly articles: Repository<HabrArticle>,
    @Optional() private readonly notifier?: NotifyService,
    @Optional() private readonly commands?: TelegramCommandRegistry,
    @Optional() private readonly callbacks?: TelegramCallbackRegistry,
    @Optional() private readonly telegram?: TelegramService,
  ) {}

  onModuleInit(): void {
    this.vector.addStatusSection(() => this.statusLines());
    this.callbacks?.register('vdr', (rest) => this.interestCallback(rest));

    const reg = this.commands;

    if (!reg) return;

    reg.register('/vector_directions', (args) => this.directionsCommand(args));
    reg.register('/vector_forecast', () => this.forecastCommand());
    reg.register('/vector_interests', () => this.interestsCommand());
  }

  // ---- reading the demand

  private habrCounter: HabrCounter = (patterns, since) =>
    this.articles
      .createQueryBuilder('a')
      .where('a."publishedAt" > :since', { since })
      .andWhere(
        '(a.title ILIKE ANY(:pats) OR a."tags"::text ILIKE ANY(:pats))',
        {
          pats: patterns,
        },
      )
      .getCount();

  async signalSources(): Promise<SignalSource[]> {
    const { tokens } = await this.profile.githubTokens();

    return [githubTopicsSource(tokens), habrSource(this.habrCounter)];
  }

  /** Reads every source on its own. One that fails keeps its old readings (and is named); the others are still read and stored. */
  async collectSignals(
    now = new Date(),
    sources?: SignalSource[],
  ): Promise<SignalsResult[]> {
    const settings = await this.vector.settings();
    const list = sources ?? (await this.signalSources());
    const results: SignalsResult[] = [];

    for (const source of list) {
      const key = `signal:${source.key}`;
      const row =
        (await this.sources.findOne({ where: { key } })) ??
        this.sources.create({ key, type: 'signal', lastOkAt: null, items: 0 });

      row.lastSyncAt = now;

      try {
        const values = await source.collect(DIRECTIONS, now);

        await this.signals.insert(
          DIRECTIONS.map((direction) => ({
            directionId: direction.id,
            source: source.key,
            value: Math.max(0, Math.round(values[direction.id] ?? 0)),
            observedAt: now,
          })),
        );
        row.lastOkAt = now;
        row.lastError = null;
        row.items = DIRECTIONS.length;
        results.push({ key: source.key, ok: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        row.lastError = message;
        results.push({ key: source.key, ok: false, error: message });
      }

      await this.sources.save(row);
    }

    settings.lastSignalsAt = now;
    await this.vector.saveSettings(settings);

    return results;
  }

  // ---- the forecast

  /** Ranks the directions for each horizon and stores the run. Returns a line for the owner and what was stored. */
  async forecast(
    now = new Date(),
  ): Promise<{ ok: boolean; status: string; lines: ForecastLine[] }> {
    const settings = await this.vector.settings();
    const skillRows = await this.skills.find();

    if (skillRows.length === 0) {
      return {
        ok: false,
        status: 'профиль пуст: сначала /vector_sync',
        lines: [],
      };
    }

    const profile = new Map(
      skillRows.map((row) => [
        row.skillId,
        { level: row.level, confidence: row.confidence },
      ]),
    );
    const history = await this.signals.find({
      where: {
        observedAt: MoreThan(
          new Date(now.getTime() - HISTORY_DAYS * 24 * 60 * 60_000),
        ),
      },
    });
    const demand = demandByDirection(
      history,
      DIRECTIONS.map((direction) => direction.id),
      now,
    );
    const interests = new Set(settings.interests ?? []);
    const ranked = new Map(
      HORIZONS.map((horizon) => [
        horizon,
        rankFor(DIRECTIONS, profile, demand, horizon, interests),
      ]),
    );

    const name = (id: string) => findSkill(id)?.name ?? id;
    const digestOf = (
      entry: ReturnType<typeof rankFor>[number],
    ): CandidateDigest => ({
      id: entry.direction.id,
      name: entry.direction.name,
      about: entry.direction.about,
      fit: entry.fit.fit,
      demand: entry.demand.demand,
      momentum: entry.demand.momentum,
      gaps: entry.fit.gaps.slice(0, 3).map((gap) => ({
        name: name(gap.skillId),
        have: gap.have,
        need: gap.need,
      })),
    });
    const input: ScenarioInput = {
      skills: skillRows.map((row) => ({
        name: name(row.skillId),
        level: row.level,
        confidence: Math.round(row.confidence * 100) / 100,
      })),
      horizons: HORIZONS.map((horizon) => ({
        horizon,
        candidates: (ranked.get(horizon) ?? [])
          .slice(0, SCENARIO_CANDIDATES)
          .map(digestOf),
      })),
    };

    let method = 'rules';
    let llmStatus = 'сценарии по шаблону (модель выключена)';
    let scenarios = new Map<string, Scenario>();

    if (settings.llmEnabled && settings.models.length > 0) {
      const result = await this.llm.scenarios(settings.models, input);

      scenarios = result.scenarios;
      llmStatus = result.status;

      if (result.model) method = `model:${result.model}`;
    }

    const snapshot = await this.snapshots.findOne({
      where: {},
      order: { id: 'DESC' },
    });
    const rows: Array<Omit<VectorForecast, 'id' | 'createdAt'>> = [];
    const lines: ForecastLine[] = [];

    for (const horizon of HORIZONS) {
      for (const entry of (ranked.get(horizon) ?? []).slice(
        0,
        KEEP_PER_HORIZON,
      )) {
        const key = scenarioKey(horizon, entry.direction.id);
        const given = scenarios.get(key) ?? null;
        // A candidate outside the model's list (rank 4–5), or one it skipped, still gets the template — the owner never sees an empty slot.
        const scenario =
          given ??
          (entry.rank <= SCENARIO_CANDIDATES
            ? templateScenario(digestOf(entry), entry.demand.sources)
            : null);
        const payload: ScenarioPayload = {
          gaps: entry.fit.gaps,
          unknown: entry.fit.unknown,
          sources: entry.demand.sources,
          scenario,
          interested: interests.has(entry.direction.id),
        };

        rows.push({
          runAt: now,
          snapshotId: snapshot?.id ?? null,
          directionsVersion: DIRECTIONS_VERSION,
          horizon,
          rank: entry.rank,
          directionId: entry.direction.id,
          fit: entry.fit.fit,
          coverage: entry.fit.coverage,
          demand: entry.demand.demand,
          momentum: entry.demand.momentum,
          score: entry.score,
          probability: given?.probability ?? null,
          method: given ? method : 'rules',
          scenario: JSON.stringify(payload),
        });
        lines.push(this.lineOf(rows[rows.length - 1]));
      }
    }

    await this.forecasts.insert(rows);
    settings.lastForecastAt = now;
    await this.vector.saveSettings(settings);

    const measured = [...demand.values()].some(
      (entry) => entry.demand !== null,
    );

    return {
      ok: true,
      status: `${llmStatus}${measured ? '' : '; спрос не измерен ни одним источником — ранжирование только по навыкам'}`,
      lines,
    };
  }

  private lineOf(row: Omit<VectorForecast, 'id' | 'createdAt'>): ForecastLine {
    let payload: ScenarioPayload = {
      gaps: [],
      unknown: [],
      sources: [],
      scenario: null,
    };

    try {
      payload = JSON.parse(row.scenario ?? '{}') as ScenarioPayload;
    } catch {
      // A row whose text cannot be read is shown without its detail.
    }

    return {
      horizon: row.horizon,
      rank: row.rank,
      directionName: findDirection(row.directionId)?.name ?? row.directionId,
      fit: row.fit,
      coverage: row.coverage,
      demand: row.demand,
      momentum: row.momentum,
      sources: payload.sources ?? [],
      gaps: payload.gaps ?? [],
      unknown: payload.unknown ?? [],
      method: row.method,
      probability: row.probability,
      assumptions: payload.scenario?.assumptions ?? [],
      indicators: payload.scenario?.indicators ?? [],
      firstStep: payload.scenario?.firstStep ?? null,
      interested: payload.interested ?? false,
    };
  }

  async latest(): Promise<{ runAt: Date | null; lines: ForecastLine[] }> {
    const last = await this.forecasts.findOne({
      where: {},
      order: { runAt: 'DESC' },
    });

    if (!last) return { runAt: null, lines: [] };

    const rows = await this.forecasts.find({ where: { runAt: last.runAt } });

    return { runAt: last.runAt, lines: rows.map((row) => this.lineOf(row)) };
  }

  // ---- the schedule

  @Interval(CHECK_EVERY_MS)
  @LeaderOnly()
  async tick(): Promise<void> {
    const settings = await this.vector.settings();

    if (!settings.enabled || this.running) return;

    const due = (mark: Date | null, every: number): boolean =>
      !mark || Date.now() - mark.getTime() >= every;

    this.running = true;

    try {
      if (due(settings.lastSignalsAt, SIGNALS_EVERY_MS)) {
        const results = await this.collectSignals();

        if (results.every((result) => !result.ok)) {
          await this.notifier?.send(
            `Vector: не удалось прочитать ни один источник спроса (${results.map((r) => `${r.key} — ${r.error}`).join('; ')}). Направления считаются по навыкам, спрос — по прежним замерам.\n\nЧТО СДЕЛАТЬ: проверьте доступ бриджа к GitHub и Habr (страница VPN), токен VECTOR_GITHUB_TOKEN на странице Secrets; повторить сейчас: /vector_forecast.`,
          );
        }
      }

      const fresh = await this.vector.settings();

      if (
        due(fresh.lastForecastAt, FORECAST_EVERY_MS) &&
        (await this.skills.count()) > 0
      ) {
        const result = await this.forecast();

        if (result.ok) {
          await this.notifier?.send(
            `Vector: готов ежемесячный прогноз направлений.\n\n${directionsText(result.lines, null, null)}`,
          );

          // The one thing the profile cannot tell: which of the directions the owner actually wants. Asked once, the first time there is a forecast.
          if (!fresh.interestsAskedAt) await this.askInterests();
        }
      }
    } catch (error) {
      this.logger.warn(
        `Vector forecast tick failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  // ---- the owner's interests

  private directionNames(): Map<string, string> {
    return new Map(
      DIRECTIONS.map((direction) => [direction.id, direction.name]),
    );
  }

  /** Asks which directions interest the owner (buttons). Returns what to tell them when it was asked by hand; null when it went out. */
  async askInterests(): Promise<string | null> {
    const chatId = this.telegram?.chatId();

    if (!this.telegram || !chatId)
      return 'Не задан чат владельца (TELEGRAM_CHAT_ID).';

    const settings = await this.vector.settings();
    const sent = await this.telegram.request('sendMessage', {
      chat_id: chatId,
      text: interestText(settings.interests ?? [], this.directionNames()),
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: interestKeyboard(DIRECTIONS) },
    });

    if (!sent.ok)
      return `Telegram не принял сообщение: ${sent.reason}`.slice(0, 300);

    settings.interestsAskedAt = new Date();
    await this.vector.saveSettings(settings);

    return null;
  }

  async interestCallback(rest: string): Promise<string> {
    const settings = await this.vector.settings();
    const names = this.directionNames();

    if (rest === 'ok') {
      settings.interestsAskedAt = settings.interestsAskedAt ?? new Date();
      await this.vector.saveSettings(settings);

      const chosen = (settings.interests ?? []).map(
        (id) => names.get(id) ?? id,
      );

      // The ranking changes, so it is recomputed in the background; the answer does not wait for a model.
      void this.forecast().catch((error: unknown) =>
        this.logger.warn(
          `Vector forecast after interests failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );

      return chosen.length > 0
        ? `Учту: ${chosen.join(', ')}. Прогноз пересчитываю — новый порядок: /vector_directions через пару минут.`
        : 'Хорошо, без отмеченных. Изменить позже: /vector_interests.';
    }

    const match = /^t:([a-z-]{1,32})$/.exec(rest);

    if (!match || !names.has(match[1])) return 'Не понял кнопку';

    settings.interests = toggleInterest(settings.interests ?? [], match[1]);
    await this.vector.saveSettings(settings);

    return settings.interests.length > 0
      ? `Отмечено: ${settings.interests.map((id) => names.get(id) ?? id).join(', ')}. «Готово» — когда закончите.`
      : 'Отметок нет. «Готово» — когда закончите.';
  }

  private async interestsCommand(): Promise<string> {
    return (
      (await this.askInterests()) ??
      'Отправил — отметьте направления кнопками выше.'
    );
  }

  // ---- what the owner sees

  async statusLines(): Promise<string[]> {
    const settings = await this.vector.settings();
    const sources = await this.sources.find({
      where: { type: 'signal' },
      order: { key: 'ASC' },
    });
    const lines = [
      settings.lastForecastAt
        ? `Направления: прогноз от ${settings.lastForecastAt.toISOString().slice(0, 10)} (/vector_directions).`
        : 'Направления: прогноза ещё нет (он строится сам после чтения профиля).',
    ];

    for (const source of sources) {
      lines.push(
        source.lastError
          ? `⚠️ ${source.key}: ${source.lastError}${source.lastOkAt ? ` (последнее удачное чтение ${source.lastOkAt.toISOString().slice(0, 10)})` : ''}`
          : `${source.key}: прочитан ${source.lastOkAt?.toISOString().slice(0, 10) ?? '—'}`,
      );
    }

    return lines;
  }

  private async directionsCommand(args: string): Promise<string> {
    const wanted = Number(args.trim());
    const horizon = HORIZONS.includes(wanted as Horizon) ? wanted : null;

    if (args.trim() && horizon === null)
      return 'Горизонт — 1, 2 или 3 (лет): /vector_directions 2';

    const { runAt, lines } = await this.latest();

    return directionsText(lines, runAt, horizon);
  }

  private async forecastCommand(): Promise<string> {
    if (this.running)
      return 'Расчёт уже идёт — подождите, результат придёт сюда же.';

    this.running = true;

    try {
      const settings = await this.vector.settings();
      const stale =
        !settings.lastSignalsAt ||
        Date.now() - settings.lastSignalsAt.getTime() >= SIGNALS_MIN_GAP_MS;
      const results = stale ? await this.collectSignals() : [];
      const result = await this.forecast();

      if (!result.ok) return `Не получилось: ${result.status}.`;

      const failed = results.filter((r) => !r.ok);

      return [
        failed.length > 0
          ? `⚠️ Не прочитано: ${failed.map((r) => `${r.key} — ${r.error}`).join('; ')}. Спрос взят из прежних замеров.`
          : stale
            ? 'Источники спроса прочитаны.'
            : 'Источники спроса читались меньше суток назад — взяты те замеры.',
        `Сценарии: ${result.status}.`,
        '',
        directionsText(result.lines, new Date(), null),
      ].join('\n');
    } finally {
      this.running = false;
    }
  }
}
