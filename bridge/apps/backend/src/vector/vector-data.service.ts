import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';

import type { ForgetResultDto } from './dto/vector-overview.dto';
import { VectorEvidence } from './entities/vector-evidence.entity';
import { VectorForecast } from './entities/vector-forecast.entity';
import { VectorQuestion } from './entities/vector-question.entity';
import { VectorRepoProposal } from './entities/vector-repo-proposal.entity';
import { VectorSkillOverride } from './entities/vector-skill-override.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { VectorSnapshot } from './entities/vector-snapshot.entity';
import { VectorSource } from './entities/vector-source.entity';
import { VectorSprintItem } from './entities/vector-sprint-item.entity';
import { VectorSprint } from './entities/vector-sprint.entity';
import { TAXONOMY_VERSION } from './taxonomy';
import { VectorService } from './vector.service';

// The owner's right to take everything out and to have it forgotten (VECTOR-PLAN.md, point 9). Both are reachable only behind the second factor (the controller
// carries @RequireStepUp()). The export is the one place the encrypted text leaves the database in clear, so the audit line names only that it happened.
// What is forgotten: the profile and everything it was built from, the interview with its answers, the forecasts and sprints, the proposed repositories. What is
// NOT: market signals (public data, nothing about the owner), messages already sent to Telegram, repositories already created on GitHub and Lab projects.

// Parsed, so the file is readable; a row whose text is not JSON is left as the string it is.
function parsed(text: string | null): unknown {
  if (text === null) return null;

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

type Table = {
  what: string;
  entity: new () => object;
};

// The order is the order of deletion: children before the rows they point at (nothing is a foreign key, but the counts then read naturally).
const FORGOTTEN: Table[] = [
  { what: 'доказательства', entity: VectorEvidence },
  { what: 'навыки профиля', entity: VectorSkill },
  { what: 'уровни, заданные вручную', entity: VectorSkillOverride },
  { what: 'версии профиля', entity: VectorSnapshot },
  { what: 'вопросы и ответы интервью', entity: VectorQuestion },
  { what: 'прогнозы', entity: VectorForecast },
  { what: 'пункты спринтов', entity: VectorSprintItem },
  { what: 'спринты', entity: VectorSprint },
  { what: 'предложенные репозитории', entity: VectorRepoProposal },
  { what: 'источники', entity: VectorSource },
];

@Injectable()
export class VectorDataService {
  private readonly logger = new Logger(VectorDataService.name);

  constructor(
    private readonly vector: VectorService,
    @InjectRepository(VectorEvidence)
    private readonly evidence: Repository<VectorEvidence>,
    @InjectRepository(VectorSkill)
    private readonly skills: Repository<VectorSkill>,
    @InjectRepository(VectorSkillOverride)
    private readonly overrides: Repository<VectorSkillOverride>,
    @InjectRepository(VectorSnapshot)
    private readonly snapshots: Repository<VectorSnapshot>,
    @InjectRepository(VectorQuestion)
    private readonly questions: Repository<VectorQuestion>,
    @InjectRepository(VectorForecast)
    private readonly forecasts: Repository<VectorForecast>,
    @InjectRepository(VectorSprint)
    private readonly sprints: Repository<VectorSprint>,
    @InjectRepository(VectorSprintItem)
    private readonly items: Repository<VectorSprintItem>,
    @InjectRepository(VectorSource)
    private readonly sources: Repository<VectorSource>,
    @InjectRepository(VectorRepoProposal)
    private readonly proposals: Repository<VectorRepoProposal>,
  ) {}

  /** Everything Vector keeps about the owner, decrypted, as one JSON document. */
  async exportAll(now = new Date()): Promise<Record<string, unknown>> {
    this.logger.warn('Vector export: the whole profile was read out');

    const settings = await this.vector.settings();

    return {
      exportedAt: now.toISOString(),
      taxonomyVersion: TAXONOMY_VERSION,
      settings,
      sources: await this.sources.find({ order: { key: 'ASC' } }),
      skills: await this.skills.find({ order: { skillId: 'ASC' } }),
      evidence: await this.evidence.find({ order: { id: 'ASC' } }),
      skillOverrides: await this.overrides.find({ order: { skillId: 'ASC' } }),
      snapshots: await this.snapshots.find({ order: { id: 'ASC' } }),
      questions: await this.questions.find({ order: { id: 'ASC' } }),
      forecasts: (await this.forecasts.find({ order: { id: 'ASC' } })).map(
        (row) => ({ ...row, scenario: parsed(row.scenario) }),
      ),
      sprints: await this.sprints.find({ order: { id: 'ASC' } }),
      sprintItems: await this.items.find({ order: { id: 'ASC' } }),
      repoProposals: await this.proposals.find({ order: { id: 'ASC' } }),
    };
  }

  /** Deletes everything the profile was built from and built, in one transaction; with `disable` also switches the module off. */
  async forgetAll(disable = true): Promise<ForgetResultDto> {
    this.logger.warn(
      `Vector forget: everything is being deleted (disable=${disable})`,
    );

    const removed = await this.evidence.manager.transaction(
      async (manager: EntityManager) => {
        const counts: ForgetResultDto['removed'] = [];

        for (const table of FORGOTTEN) {
          const count = await manager.count(table.entity);

          await manager.clear(table.entity);
          counts.push({ what: table.what, count });
        }

        return counts;
      },
    );

    const settings = await this.vector.settings();

    settings.interests = [];
    settings.interestsAskedAt = null;
    settings.lastSyncAt = null;
    settings.lastForecastAt = null;
    settings.lastBacktestQuarter = null;

    if (disable) settings.enabled = false;

    await this.vector.saveSettings(settings);

    return {
      removed,
      disabled: disable,
      notes: [
        'Остались: сообщения, уже отправленные в Telegram (удалите их в чате), репозитории, созданные на GitHub, и проекты в Lab; рыночные сигналы (это публичные данные, не о вас).',
        disable
          ? 'Vector выключен, чтобы завтра не прочитать GitHub заново. Включить: /vector_on.'
          : 'Vector остался включён: ближайшее чтение GitHub построит профиль заново.',
      ],
    };
  }
}
