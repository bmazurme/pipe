import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type {
  SkillLevelDto,
  UpdateVectorSettingsDto,
} from './dto/vector-overview.dto';
import { VectorSettings } from './entities/vector-settings.entity';
import { VectorSkillOverride } from './entities/vector-skill-override.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { findSkill } from './taxonomy';
import { MANUAL_CONFIDENCE } from './vector-defaults';
import { VectorProfileService } from './vector-profile.service';
import { VectorService } from './vector.service';

export function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zone });

    return true;
  } catch {
    return false;
  }
}

// What the owner changes by hand on the Vector page (stage 7): the level of a skill, and the module's settings (the same ones the /vector_… commands change).
// Not exposed here, on purpose: whether new repositories are private (there is no switch for «public by default»), the GitHub accounts and the chat (Telegram commands).
@Injectable()
export class VectorManualService {
  constructor(
    private readonly vector: VectorService,
    private readonly profile: VectorProfileService,
    @InjectRepository(VectorSkillOverride)
    private readonly overrides: Repository<VectorSkillOverride>,
    @InjectRepository(VectorSkill)
    private readonly skills: Repository<VectorSkill>,
  ) {}

  /** Sets the owner's level of a skill. The row the page reads is updated at once; the rebuild that follows keeps it (an override outranks counters and models). */
  async setLevel(skillId: string, dto: SkillLevelDto): Promise<void> {
    if (!findSkill(skillId)) throw new NotFoundException('Unknown skill');

    const note = dto.note?.trim() ? dto.note.trim() : null;

    await this.overrides.save(
      this.overrides.create({ skillId, level: dto.level, note }),
    );

    const existing = await this.skills.findOne({ where: { skillId } });

    await this.skills.save(
      this.skills.create({
        skillId,
        level: dto.level,
        confidence: MANUAL_CONFIDENCE,
        evidenceCount: existing?.evidenceCount ?? 0,
        lastEvidenceAt: existing?.lastEvidenceAt ?? null,
        method: 'manual',
        note,
      }),
    );

    this.profile.rebuildSoon();
  }

  /** Gives the level back to the counters and the model. False when there was no correction. */
  async clearLevel(skillId: string): Promise<boolean> {
    if (!findSkill(skillId)) throw new NotFoundException('Unknown skill');

    const removed = await this.overrides.delete({ skillId });

    if ((removed.affected ?? 0) === 0) return false;

    // The calculated value comes back with the rebuild; until then the skill reads «no data» rather than the old manual level.
    await this.skills.delete({ skillId, method: 'manual' });
    this.profile.rebuildSoon();

    return true;
  }

  /** Applies the fields that were sent; what depends on the current values (the hours) is checked against the result. */
  async updateSettings(dto: UpdateVectorSettingsDto): Promise<void> {
    const settings = await this.vector.settings();
    const next = Object.assign(new VectorSettings(), settings);

    if (dto.enabled !== undefined) next.enabled = dto.enabled;
    if (dto.models !== undefined) next.models = [...dto.models];
    if (dto.llmEnabled !== undefined) next.llmEnabled = dto.llmEnabled;
    if (dto.answersToModel !== undefined)
      next.answersToModel = dto.answersToModel;
    if (dto.questionsPerDay !== undefined)
      next.questionsPerDay = dto.questionsPerDay;
    if (dto.questionFromHour !== undefined)
      next.questionFromHour = dto.questionFromHour;
    if (dto.questionToHour !== undefined)
      next.questionToHour = dto.questionToHour;
    if (dto.sprintEnabled !== undefined) next.sprintEnabled = dto.sprintEnabled;
    if (dto.sprintWeekday !== undefined) next.sprintWeekday = dto.sprintWeekday;
    if (dto.sprintHour !== undefined) next.sprintHour = dto.sprintHour;
    if (dto.sprintItems !== undefined) next.sprintItems = dto.sprintItems;

    if (dto.timezone !== undefined) {
      if (!validZone(dto.timezone)) {
        throw new BadRequestException(
          'timezone must be an IANA zone, e.g. Europe/Moscow',
        );
      }

      next.timezone = dto.timezone;
    }

    if (next.questionFromHour >= next.questionToHour) {
      throw new BadRequestException(
        'questionFromHour must be earlier than questionToHour',
      );
    }

    await this.vector.saveSettings(next);

    // The model now sees (or stops seeing) the answers: the profile is rebuilt so the change is not left until the next read.
    if (
      dto.answersToModel !== undefined &&
      dto.answersToModel !== settings.answersToModel
    ) {
      this.profile.rebuildSoon();
    }
  }
}
