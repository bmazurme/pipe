import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import {
  type IncomeProfileSource,
  IncomeProfileSources,
  type OwnerProfile,
} from '../income/profile-sources';
import { VectorSkill } from './entities/vector-skill.entity';
import { DIMENSION_TITLES, findSkill } from './taxonomy';
import { VectorForecastService } from './vector-forecast.service';

// Vector's profile as a source for the Income module (INCOME-PLAN.md, stage 2). Income owns the interface and the registry and knows nothing about
// Vector; Vector registers here at start-up. What it hands over is the same aggregate the forecast's model sees — skill names, levels, confidence and the
// latest directions — never evidence, repository names, interview answers or the model's notes.
@Injectable()
export class VectorIncomeProfile implements IncomeProfileSource, OnModuleInit {
  readonly name = 'Vector';

  constructor(
    @InjectRepository(VectorSkill)
    private readonly skills: Repository<VectorSkill>,
    private readonly forecast: VectorForecastService,
    private readonly sources: IncomeProfileSources,
  ) {}

  onModuleInit(): void {
    this.sources.register(this);
  }

  async read(): Promise<OwnerProfile | null> {
    const rows = await this.skills.find({
      select: {
        skillId: true,
        level: true,
        confidence: true,
        updatedAt: true,
      },
    });

    if (rows.length === 0) return null;

    const latest = await this.forecast.latest();
    const updatedAt = rows.reduce<Date | null>(
      (newest, row) =>
        !newest || row.updatedAt > newest ? row.updatedAt : newest,
      null,
    );

    return {
      updatedAt,
      skills: rows.flatMap((row) => {
        const skill = findSkill(row.skillId);

        return skill
          ? [
              {
                name: skill.name,
                area: DIMENSION_TITLES[skill.dimension],
                level: row.level,
                confidence: row.confidence,
              },
            ]
          : [];
      }),
      directions: latest.lines
        .filter((line) => line.rank <= 3)
        .map((line) => ({
          horizonYears: line.horizon,
          name: line.directionName,
          fit: line.fit,
          demand: line.demand,
          momentum: line.momentum,
        })),
    };
  }
}
