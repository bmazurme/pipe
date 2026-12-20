import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type {
  DimensionViewDto,
  EvidenceViewDto,
  VectorOverviewDto,
} from './dto/vector-overview.dto';
import { VectorEvidence } from './entities/vector-evidence.entity';
import { VectorQuestion } from './entities/vector-question.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { VectorSnapshot } from './entities/vector-snapshot.entity';
import { VectorSource } from './entities/vector-source.entity';
import { VectorSprintItem } from './entities/vector-sprint-item.entity';
import { VectorSprint } from './entities/vector-sprint.entity';
import { dimensionLevels } from './overview';
import { QUESTION_BANK } from './question-bank';
import {
  DIMENSIONS,
  DIMENSION_TITLES,
  TAXONOMY_VERSION,
  findSkill,
  skillsOf,
} from './taxonomy';
import { VectorForecastService } from './vector-forecast.service';
import { VectorService } from './vector.service';

const HISTORY_POINTS = 12;
const MAX_EVIDENCE_ROWS = 200;

// Everything the Vector page shows, in one read: the profile by dimension, the sources, the interview, the latest forecast and sprint, and how the profile
// changed. Owner-only (the controller's guards); nothing here writes.
@Injectable()
export class VectorOverviewService {
  constructor(
    private readonly vector: VectorService,
    private readonly forecast: VectorForecastService,
    @InjectRepository(VectorSkill)
    private readonly skills: Repository<VectorSkill>,
    @InjectRepository(VectorSource)
    private readonly sources: Repository<VectorSource>,
    @InjectRepository(VectorQuestion)
    private readonly questions: Repository<VectorQuestion>,
    @InjectRepository(VectorSnapshot)
    private readonly snapshots: Repository<VectorSnapshot>,
    @InjectRepository(VectorSprint)
    private readonly sprints: Repository<VectorSprint>,
    @InjectRepository(VectorSprintItem)
    private readonly items: Repository<VectorSprintItem>,
    @InjectRepository(VectorEvidence)
    private readonly evidence: Repository<VectorEvidence>,
  ) {}

  async overview(): Promise<VectorOverviewDto> {
    const settings = await this.vector.settings();
    const rows = await this.skills.find();
    const byId = new Map(rows.map((row) => [row.skillId, row]));
    const levels = dimensionLevels(
      rows.map((row) => ({
        id: row.skillId,
        level: row.level,
        confidence: row.confidence,
      })),
    );

    const dimensions: DimensionViewDto[] = DIMENSIONS.map((dimension) => {
      const level = levels.find((entry) => entry.dimension === dimension);

      return {
        id: dimension,
        title: DIMENSION_TITLES[dimension],
        level: level?.level ?? null,
        measured: level?.measured ?? 0,
        total: level?.total ?? 0,
        skills: skillsOf(dimension).map((skill) => {
          const row = byId.get(skill.id);

          return {
            skillId: skill.id,
            name: skill.name,
            about: skill.about,
            level: row?.level ?? null,
            confidence: row?.confidence ?? null,
            evidenceCount: row?.evidenceCount ?? 0,
            lastEvidenceAt: row?.lastEvidenceAt ?? null,
            method: row?.method ?? null,
            note: row?.note ?? null,
          };
        }),
      };
    });

    const questions = await this.questions.find();
    const open = questions.find((row) => row.status === 'asked');
    const latest = await this.forecast.latest();
    const sprint = await this.sprints.findOne({
      where: {},
      order: { id: 'DESC' },
    });
    const sprintItems = sprint
      ? await this.items.find({
          where: { sprintId: sprint.id },
          order: { position: 'ASC' },
        })
      : [];
    const snapshots = (
      await this.snapshots.find({
        order: { id: 'DESC' },
        take: HISTORY_POINTS,
      })
    ).reverse();

    return {
      taxonomyVersion: TAXONOMY_VERSION,
      settings: {
        enabled: settings.enabled,
        models: settings.models,
        llmEnabled: settings.llmEnabled,
        answersToModel: settings.answersToModel,
        newReposPrivate: settings.newReposPrivate,
        githubLogins: settings.githubLogins,
        questionsPerDay: settings.questionsPerDay,
        questionFromHour: settings.questionFromHour,
        questionToHour: settings.questionToHour,
        sprintEnabled: settings.sprintEnabled,
        sprintWeekday: settings.sprintWeekday,
        sprintHour: settings.sprintHour,
        sprintItems: settings.sprintItems,
        timezone: settings.timezone,
        chatTitle: settings.chatTitle,
        lastSyncAt: settings.lastSyncAt,
        lastForecastAt: settings.lastForecastAt,
      },
      dimensions,
      sources: (await this.sources.find({ order: { key: 'ASC' } })).map(
        (source) => ({
          key: source.key,
          type: source.type,
          lastSyncAt: source.lastSyncAt,
          lastOkAt: source.lastOkAt,
          lastError: source.lastError,
          items: source.items,
        }),
      ),
      questions: {
        answered: questions.filter((row) => row.status === 'answered').length,
        skipped: questions.filter((row) => row.status === 'skipped').length,
        total: QUESTION_BANK.length,
        open: open
          ? {
              id: open.id,
              text: open.text,
              skillName: findSkill(open.skillId)?.name ?? open.skillId,
              askedAt: open.askedAt,
            }
          : null,
      },
      forecast: {
        runAt: latest.runAt,
        lines: latest.lines.map((line) => ({
          horizon: line.horizon,
          rank: line.rank,
          directionName: line.directionName,
          fit: line.fit,
          coverage: line.coverage,
          demand: line.demand,
          momentum: line.momentum,
          sources: line.sources,
          gaps: line.gaps.map((gap) => ({
            skillId: gap.skillId,
            name: findSkill(gap.skillId)?.name ?? gap.skillId,
            have: gap.have,
            need: gap.need,
          })),
          unknown: line.unknown.map(
            (skillId) => findSkill(skillId)?.name ?? skillId,
          ),
          method: line.method,
          probability: line.probability,
          assumptions: line.assumptions,
          indicators: line.indicators,
          firstStep: line.firstStep,
          interested: line.interested ?? false,
        })),
      },
      sprint: sprint
        ? {
            weekKey: sprint.weekKey,
            sentAt: sprint.sentAt,
            items: sprintItems.map((item) => ({
              id: item.id,
              position: item.position,
              kind: item.kind,
              skillName: findSkill(item.skillId)?.name ?? item.skillId,
              title: item.title,
              url: item.url,
              minutes: item.minutes,
              why: item.why,
              feedback: item.feedback,
              doneAt: item.doneAt,
            })),
          }
        : null,
      history: snapshots.map((snapshot) => ({
        at: snapshot.createdAt,
        dimensions: dimensionLevels(
          snapshot.skills.map((skill) => ({
            id: skill.id,
            level: skill.level,
            confidence: skill.confidence,
          })),
        ).map((entry) => ({
          dimension: entry.dimension,
          level: entry.level,
        })),
      })),
    };
  }

  /** The facts behind one skill, strongest first. The text is what the owner sees nowhere else: an answer to the interview, a position of a CV. */
  async evidenceOf(skillId: string): Promise<EvidenceViewDto[] | null> {
    if (!findSkill(skillId)) return null;

    const rows = await this.evidence.find({
      where: { skillId },
      order: { weight: 'DESC', id: 'ASC' },
      take: MAX_EVIDENCE_ROWS,
    });

    return rows.map((row) => ({
      id: row.id,
      sourceKey: row.sourceKey,
      text: row.text,
      weight: row.weight,
      observedAt: row.observedAt,
    }));
  }
}
