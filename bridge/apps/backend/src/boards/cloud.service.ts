import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { CloudReportDto } from './dto/cloud.dto';
import { CloudReport } from './entities/cloud-report.entity';
import { assessCloud, CloudAssessment, CloudData } from './cloud';

export interface CloudView extends CloudAssessment {
  host: string;
  reportedAt: string;
  data: CloudData;
}

@Injectable()
export class CloudService {
  constructor(
    @InjectRepository(CloudReport)
    private readonly reports: Repository<CloudReport>,
  ) {}

  // The VM's own account of itself. Only the latest is kept: the Dashboard shows now, not history.
  async record(userId: number, dto: CloudReportDto): Promise<void> {
    await this.reports.upsert(
      {
        userId,
        host: dto.host,
        reportedAt: new Date(),
        data: dto as unknown as CloudData,
      },
      ['userId', 'host'],
    );
  }

  // When the named backup was taken, from the newest cloud report that carries it (whoever's key sent it): the report's moment minus the age the
  // agent measured on the VM's own disk. null when no report has it. The Dashboard's «Бэкапы» tile falls back on this when it cannot read the home
  // Garage (the cloud VM leads: its backend sits outside the home LAN, but its agent reports the leader's own dump — name `bridge-dump`).
  async backupTakenAt(name: string): Promise<Date | null> {
    const rows = await this.reports.find({ order: { reportedAt: 'DESC' } });

    for (const row of rows) {
      const backup = row.data.backups?.find((entry) => entry.name === name);

      if (typeof backup?.ageHours === 'number') {
        return new Date(row.reportedAt.getTime() - backup.ageHours * 3_600_000);
      }
    }

    return null;
  }

  async list(userId: number, now = new Date()): Promise<CloudView[]> {
    const rows = await this.reports.find({
      where: { userId },
      order: { host: 'ASC' },
    });

    return rows.map((row) => ({
      host: row.host,
      reportedAt: row.reportedAt.toISOString(),
      data: row.data,
      ...assessCloud(row.data, row.reportedAt, now),
    }));
  }
}
