import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';

import { DeploymentAccessService } from '../auth/deployment-access';
import { LeaderOnly } from '../leader/leader-only.decorator';
import { TelegramCommandRegistry } from '../loop/telegram-callbacks';
import { SecretsService } from '../secrets/secrets.service';
import { NotifyService } from '../telegram/notify.service';
import { VectorEvidence } from './entities/vector-evidence.entity';
import { VectorSkillOverride } from './entities/vector-skill-override.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { VectorSnapshot } from './entities/vector-snapshot.entity';
import { VectorSource } from './entities/vector-source.entity';
import { type EvidenceItem, evidenceOf } from './evidence-rules';
import { LOGIN_RE, collectGithub } from './github-collector';
import { countersOf, evidenceHash } from './profile-counters';
import type { SkillDigest } from './profile-llm';
import { answerOf } from './interview-pick';
import { diffText, profileText } from './profile-text';
import { SKILLS, TAXONOMY_VERSION, findSkill } from './taxonomy';
import { GITHUB_TOKEN_SECRET, MANUAL_CONFIDENCE } from './vector-defaults';
import { VectorProfileLlmService } from './vector-profile-llm.service';
import { VectorService } from './vector.service';

export const INTERVIEW_SOURCE = 'interview';
const SYNC_CHECK_EVERY_MS = 60 * 60_000;
const SYNC_EVERY_MS = 24 * 60 * 60_000;
const MAX_LOGINS = 5;
const DIGEST_FACETS = 5;

export interface SyncResult {
  key: string;
  ok: boolean;
  items: number;
  error?: string;
}

// The profile of the owner's technical skills, built from public GitHub repositories (VECTOR-PLAN.md, stage 1). Pool: several accounts, each read on its own — one that
// fails keeps its old evidence and is named in /vector — and the level of a skill is the counters' (no model), refined by a model from the pool when one answers,
// so a down model, a down provider or a down GitHub degrades the profile and never stops it. Read once a day by the leader (the mark is in the database).
@Injectable()
export class VectorProfileService implements OnModuleInit {
  private readonly logger = new Logger(VectorProfileService.name);
  private running = false;
  private told = new Set<string>();

  constructor(
    private readonly vector: VectorService,
    @InjectRepository(VectorSource)
    private readonly sources: Repository<VectorSource>,
    @InjectRepository(VectorEvidence)
    private readonly evidence: Repository<VectorEvidence>,
    @InjectRepository(VectorSkill)
    private readonly skills: Repository<VectorSkill>,
    @InjectRepository(VectorSnapshot)
    private readonly snapshots: Repository<VectorSnapshot>,
    private readonly llm: VectorProfileLlmService,
    @Optional() private readonly notifier?: NotifyService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly commands?: TelegramCommandRegistry,
    // The owner's own GitHub token lives in their Secrets (VECTOR_GITHUB_TOKEN); it is read here, on the server, and never leaves it.
    @Optional() private readonly secrets?: SecretsService,
    @Optional() private readonly access?: DeploymentAccessService,
    @Optional()
    @InjectRepository(VectorSkillOverride)
    private readonly overrides?: Repository<VectorSkillOverride>,
  ) {}

  onModuleInit(): void {
    this.vector.addStatusSection(() => this.statusLines());

    const reg = this.commands;

    if (!reg) return;

    reg.register('/vector_profile', () => this.profileCommand());
    reg.register('/vector_github', (args) => this.githubCommand(args));
    reg.register('/vector_sync', () => this.syncCommand());
    reg.register('/vector_llm', (args) => this.llmCommand(args));
  }

  // ---- reading the sources

  /** Reads every configured account. One that fails keeps its old evidence; the others are still read. */
  async sync(now = new Date()): Promise<SyncResult[]> {
    const settings = await this.vector.settings();
    const { tokens } = await this.githubTokens();
    const results: SyncResult[] = [];

    for (const login of settings.githubLogins) {
      const key = `github:${login}`;
      const source =
        (await this.sources.findOne({ where: { key } })) ??
        this.sources.create({ key, type: 'github', lastOkAt: null, items: 0 });

      source.lastSyncAt = now;

      try {
        const facts = await collectGithub(login, tokens);
        const items = facts.flatMap(evidenceOf);

        await this.replaceEvidence(key, items);
        source.lastOkAt = now;
        source.lastError = null;
        source.items = facts.length;
        results.push({ key, ok: true, items: facts.length });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        source.lastError = message;
        results.push({ key, ok: false, items: source.items, error: message });
      }

      await this.sources.save(source);
    }

    settings.lastSyncAt = now;
    await this.vector.saveSettings(settings);

    return results;
  }

  private async replaceEvidence(
    sourceKey: string,
    items: EvidenceItem[],
  ): Promise<void> {
    await this.evidence.manager.transaction(async (manager) => {
      await manager.delete(VectorEvidence, { sourceKey });

      if (items.length > 0) {
        await manager.insert(
          VectorEvidence,
          items.map((item) => ({ ...item, sourceKey })),
        );
      }
    });
  }

  // The GitHub tokens, in the order they are tried: the owner's own one from their Secrets (it sees their private repositories), then the loop's, then none at
  // all (public data). A missing or unreadable one only means the next is used.
  async githubTokens(): Promise<{ tokens: string[]; own: boolean }> {
    const tokens: string[] = [];
    let own = false;

    try {
      const ownerId = await this.access?.ownerId();
      const secret =
        ownerId == null
          ? null
          : await this.secrets?.findValueByName(ownerId, GITHUB_TOKEN_SECRET);

      if (secret?.trim()) {
        tokens.push(secret.trim());
        own = true;
      }
    } catch (error) {
      this.logger.warn(
        `Vector: ${GITHUB_TOKEN_SECRET} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const loop = this.config?.get<string>('LOOP_GITHUB_TOKEN');

    if (loop && !tokens.includes(loop)) tokens.push(loop);

    return { tokens, own };
  }

  // ---- building the profile

  /** Builds the profile from the evidence. Unchanged evidence = nothing to do (and no model is asked), unless `force`. */
  async rebuild(
    force = false,
  ): Promise<{ changed: boolean; status: string; diff: string[] }> {
    const settings = await this.vector.settings();
    const rows = await this.evidence.find();
    const overrides = (await this.overrides?.find()) ?? [];
    // The owner's corrections are part of what the profile is built from: changing one must rebuild even when the evidence did not move.
    const hash = evidenceHash([
      ...rows,
      ...overrides.map((o) => ({
        skillId: o.skillId,
        hash: `override:${o.level}:${o.note ?? ''}`,
      })),
    ]);
    const previous = await this.snapshots.findOne({
      where: {},
      order: { id: 'DESC' },
    });

    if (!force && previous && previous.evidenceHash === hash) {
      return { changed: false, status: 'данные не менялись', diff: [] };
    }

    const counters = countersOf(rows);
    let method = 'counters';
    let status = counters.length === 0 ? 'данных пока нет' : 'по счётчикам';
    const notes = new Map<string, string>();
    let levels = new Map(
      counters.map((counter) => [counter.skillId, counter.level]),
    );
    let confidence = new Map(
      counters.map((counter) => [counter.skillId, counter.confidence]),
    );

    if (
      settings.llmEnabled &&
      counters.length > 0 &&
      settings.models.length > 0
    ) {
      const refined = await this.llm.refine(
        settings.models,
        digestsOf(rows, counters, settings.answersToModel),
        counters,
      );

      status = refined.status;

      if (refined.model) {
        method = `model:${refined.model}`;
        levels = new Map(
          counters.map((c) => [
            c.skillId,
            refined.refinements.get(c.skillId)?.level ?? c.level,
          ]),
        );
        confidence = new Map(
          counters.map((c) => [
            c.skillId,
            refined.refinements.has(c.skillId)
              ? Math.min(0.6, c.confidence + 0.1)
              : c.confidence,
          ]),
        );

        for (const [skillId, refinement] of refined.refinements) {
          if (refinement.why) notes.set(skillId, refinement.why);
        }
      }
    } else if (!settings.llmEnabled) {
      status = 'по счётчикам (модель выключена: /vector_llm on)';
    }

    // The owner's word outranks the counters and the model: level as set, confidence high, even for a skill with no evidence at all.
    const manual = new Map(overrides.map((o) => [o.skillId, o]));
    const counterOf = new Map(counters.map((c) => [c.skillId, c]));
    const built = [...new Set([...counterOf.keys(), ...manual.keys()])]
      .filter((skillId) => findSkill(skillId))
      .map((skillId) => {
        const counter = counterOf.get(skillId);
        const own = manual.get(skillId);

        return {
          skillId,
          level: own ? own.level : (levels.get(skillId) ?? counter?.level ?? 0),
          confidence: own
            ? MANUAL_CONFIDENCE
            : (confidence.get(skillId) ?? counter?.confidence ?? 0),
          evidenceCount: counter?.evidenceCount ?? 0,
          lastEvidenceAt: counter?.lastEvidenceAt ?? null,
          method: own ? 'manual' : method,
          note: own ? own.note : (notes.get(skillId) ?? null),
        };
      });

    await this.skills.manager.transaction(async (manager) => {
      const ids = built.map((skill) => skill.skillId);

      if (ids.length > 0)
        await manager.delete(VectorSkill, { skillId: Not(In(ids)) });
      else await manager.clear(VectorSkill);

      for (const skill of built) {
        await manager.save(manager.create(VectorSkill, skill));
      }
    });

    const skills = built.map((skill) => ({
      id: skill.skillId,
      level: skill.level,
      confidence: skill.confidence,
    }));

    await this.snapshots.save(
      this.snapshots.create({
        taxonomyVersion: TAXONOMY_VERSION,
        method,
        evidenceHash: hash,
        skills,
      }),
    );

    return {
      changed: true,
      status,
      diff: diffText(
        previous?.skills ?? [],
        skills,
        (id) => findSkill(id)?.name ?? id,
      ),
    };
  }

  // ---- the daily read

  @Interval(SYNC_CHECK_EVERY_MS)
  @LeaderOnly()
  async syncTick(): Promise<void> {
    const settings = await this.vector.settings();

    if (!settings.enabled || settings.githubLogins.length === 0) return;

    if (
      settings.lastSyncAt &&
      Date.now() - settings.lastSyncAt.getTime() < SYNC_EVERY_MS
    )
      return;

    const results = await this.runOnce();

    if (
      results &&
      results.length > 0 &&
      results.every((result) => !result.ok)
    ) {
      const day = new Date().toISOString().slice(0, 10);

      if (!this.told.has(day)) {
        this.told.add(day);
        await this.notifier?.send(
          `Vector: не удалось прочитать ни один аккаунт GitHub (${results.map((r) => `${r.key.replace('github:', '')} — ${r.error}`).join('; ')}). Профиль остаётся по прежним данным.\n\nЧТО СДЕЛАТЬ: проверьте логины командой /vector_github; повторить сейчас: /vector_sync. Если GitHub недоступен из бриджа — проверьте VPN (страница VPN) и повторите позже.`,
        );
      }
    }
  }

  // A new answer of the interview changes the evidence: the profile is rebuilt without making the answerer wait for it (a model may take minutes). When a read
  // is running already, the rebuild is asked for once more after it, so the answer is not left out until tomorrow.
  private rebuildQueued = false;

  rebuildSoon(): void {
    if (this.running) {
      this.rebuildQueued = true;

      return;
    }

    this.running = true;
    this.rebuild()
      .catch((error: unknown) =>
        this.logger.warn(
          `Vector rebuild failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
      .finally(() => this.release());
  }

  private release(): void {
    this.running = false;

    if (this.rebuildQueued) {
      this.rebuildQueued = false;
      this.rebuildSoon();
    }
  }

  /** Reads every account and builds the profile now (what the owner's /vector_sync does), unless a read is running. Null = skipped or failed. */
  async refresh(): Promise<SyncResult[] | null> {
    return this.runOnce();
  }

  private async runOnce(): Promise<SyncResult[] | null> {
    if (this.running) return null;

    this.running = true;

    try {
      const results = await this.sync();

      await this.rebuild();

      return results;
    } catch (error) {
      this.logger.warn(
        `Vector sync failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return null;
    } finally {
      this.release();
    }
  }

  // ---- what the owner sees

  async statusLines(): Promise<string[]> {
    const settings = await this.vector.settings();
    const sources = await this.sources.find({ order: { key: 'ASC' } });
    const count = await this.skills.count();
    const { own } = await this.githubTokens();
    const lines = [
      `Токен GitHub: ${own ? `${GITHUB_TOKEN_SECRET} из Secrets (видны и приватные репозитории своего аккаунта)` : `${GITHUB_TOKEN_SECRET} в Secrets не найден — читаются только публичные репозитории (страница Secrets → добавить)`}.`,
      `Новые репозитории Vector: ${settings.newReposPrivate ? 'приватные' : 'как решите при создании'}.`,
      `Профиль: ${count > 0 ? `${count} навыков с данными из ${SKILLS.length}` : 'ещё не построен'}${settings.llmEnabled ? '' : ' (модель выключена)'}.`,
    ];

    if (settings.githubLogins.length === 0) {
      lines.push('GitHub: аккаунты не заданы — /vector_github логин');
    }

    for (const source of sources.filter((s) =>
      settings.githubLogins.includes(s.key.replace('github:', '')),
    )) {
      lines.push(
        source.lastError
          ? `⚠️ ${source.key}: ${source.lastError}${source.lastOkAt ? ` (последнее удачное чтение ${source.lastOkAt.toISOString().slice(0, 10)})` : ''}`
          : `${source.key}: репозиториев ${source.items}, прочитано ${source.lastOkAt?.toISOString().slice(0, 10) ?? '—'}`,
      );
    }

    return lines;
  }

  private async profileCommand(): Promise<string> {
    const rows = await this.skills.find();
    const settings = await this.vector.settings();

    return profileText(
      rows,
      settings.githubLogins.map((login) => `github:${login}`),
    );
  }

  private async githubCommand(args: string): Promise<string> {
    const settings = await this.vector.settings();
    const words = args.split(/[\s,]+/).filter(Boolean);

    if (words.length === 0) {
      return settings.githubLogins.length > 0
        ? `Аккаунты GitHub для профиля: ${settings.githubLogins.join(', ')}. Изменить: /vector_github логин1 логин2; убрать все: /vector_github off`
        : 'Аккаунты GitHub не заданы. Задать: /vector_github логин (до 5, читаются только публичные репозитории).';
    }

    const next =
      words[0].toLowerCase() === 'off'
        ? []
        : [
            ...new Set(
              words.map((word) =>
                word
                  .replace(/^https?:\/\/github\.com\//i, '')
                  .replace(/\/+$/, ''),
              ),
            ),
          ];
    const bad = next.filter((login) => !LOGIN_RE.test(login));

    if (bad.length > 0)
      return `Не похоже на логин GitHub: ${bad.map((b) => b.slice(0, 40)).join(', ')}.`;

    if (next.length > MAX_LOGINS) return `Не больше ${MAX_LOGINS} аккаунтов.`;

    const dropped = settings.githubLogins.filter(
      (login) => !next.includes(login),
    );

    settings.githubLogins = next;
    await this.vector.saveSettings(settings);

    if (dropped.length > 0) {
      const keys = dropped.map((login) => `github:${login}`);

      await this.evidence.delete({ sourceKey: In(keys) });
      await this.sources.delete({ key: In(keys) });
      await this.rebuild(true);
    }

    return next.length > 0
      ? `Готово: ${next.join(', ')}. Прочитать и построить профиль сейчас: /vector_sync (иначе — в ближайшую ночную проверку).`
      : 'Аккаунты убраны, свидетельства из них удалены.';
  }

  private async syncCommand(): Promise<string> {
    const settings = await this.vector.settings();

    if (settings.githubLogins.length === 0)
      return 'Сначала задайте аккаунт: /vector_github логин';

    if (this.running)
      return 'Чтение уже идёт — подождите, результат придёт в /vector_profile.';

    this.running = true;

    try {
      const results = await this.sync();
      const built = await this.rebuild(true);
      const lines = results.map((result) =>
        result.ok
          ? `✅ ${result.key}: репозиториев ${result.items}`
          : `⚠️ ${result.key}: ${result.error}`,
      );

      lines.push(`Профиль: ${built.status}.`);

      if (built.diff.length > 0) lines.push('Что изменилось:', ...built.diff);

      lines.push('Показать: /vector_profile');

      return lines.join('\n');
    } finally {
      this.release();
    }
  }

  private async llmCommand(args: string): Promise<string> {
    const settings = await this.vector.settings();
    const [first, second] = args.trim().toLowerCase().split(/\s+/);

    if (first === 'answers') {
      if (second !== 'on' && second !== 'off') {
        return `Чтение ваших ответов на вопросы интервью моделью: ${settings.answersToModel ? 'разрешено' : 'запрещено'}. Ответы называют клиентов, сделки и деньги; пока запрещено, они учитываются только по длине и числам. /vector_llm answers on|off`;
      }

      settings.answersToModel = second === 'on';
      await this.vector.saveSettings(settings);
      this.rebuildSoon();

      return settings.answersToModel
        ? 'Модель из пула будет читать ваши ответы (до 600 знаков каждого, с уже скрытыми ключами) и оценивать по ним навыки. Отключить: /vector_llm answers off'
        : 'Ответы модели не показываются: они учитываются только по длине и числам.';
    }

    if (first !== 'on' && first !== 'off') {
      return `Уточнение уровней моделью: ${settings.llmEnabled ? 'включено' : 'выключено'}. Модель видит только сводку по навыкам (языки, темы, числа), не названия и описания проектов; ваши ответы интервью — только если разрешено: ${settings.answersToModel ? 'разрешено' : 'нет'}. /vector_llm on|off · /vector_llm answers on|off`;
    }

    settings.llmEnabled = first === 'on';
    await this.vector.saveSettings(settings);

    return settings.llmEnabled
      ? 'Модель будет уточнять уровни.'
      : 'Уровни — только по счётчикам.';
  }
}

/** Per skill: the languages and topics behind its evidence (no names), the most frequent first. */
export function digestsOf(
  rows: Array<{ skillId: string; text: string; sourceKey?: string }>,
  counters: Array<{ skillId: string; level: number; evidenceCount: number }>,
  includeAnswers = false,
): SkillDigest[] {
  return counters.flatMap((counter) => {
    const skill = findSkill(counter.skillId);

    if (!skill) return [];

    const own = rows.filter((row) => row.skillId === counter.skillId);
    const interview = own.filter((row) => row.sourceKey === INTERVIEW_SOURCE);
    // Evidence of an upload (a CV, a LinkedIn export) is a list of words the owner wrote about themselves, not «language 60%»: it only counts, and none of
    // its text goes to a model.
    const whys = own
      .filter(
        (row) =>
          row.sourceKey !== INTERVIEW_SOURCE &&
          !row.sourceKey?.startsWith('upload:'),
      )
      .map((row) =>
        row.text.split(': ').slice(1).join(': ').split(';')[0].trim(),
      )
      .filter(Boolean);
    const top = (items: string[]) => {
      const counts = new Map<string, number>();

      for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);

      return [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, DIGEST_FACETS)
        .map(([item]) => item);
    };

    return [
      {
        skillId: skill.id,
        name: skill.name,
        about: skill.about,
        counterLevel: counter.level,
        evidenceCount: counter.evidenceCount,
        languages: top(
          whys
            .filter((why) => !why.startsWith('тема '))
            .map((why) => why.replace(/\s+\d+%$/, '')),
        ),
        topics: top(
          whys
            .filter((why) => why.startsWith('тема '))
            .map((why) => why.slice(5)),
        ),
        // What the owner wrote goes to a model only when they allowed it (/vector_llm answers on).
        answers: includeAnswers
          ? interview
              .map((row) => answerOf(row.text))
              .filter(Boolean)
              .slice(0, 3)
          : [],
        maxStep: interview.length > 0 ? 2 : 1,
      },
    ];
  });
}
