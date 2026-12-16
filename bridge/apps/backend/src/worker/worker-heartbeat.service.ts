import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { WorkerHeartbeat } from './entities/worker-heartbeat.entity';
import { isWorkerOnline } from './worker-online';

export interface WorkerHeartbeatStatus {
  name: string;
  lastSeenAt: Date;
  isUp: boolean;
}

@Injectable()
export class WorkerHeartbeatService {
  constructor(
    @InjectRepository(WorkerHeartbeat)
    private readonly repository: Repository<WorkerHeartbeat>,
  ) {}

  async record(userId: number, workerName: string): Promise<void> {
    await this.repository.upsert(
      { userId, workerName, lastSeenAt: new Date() },
      ['userId', 'workerName'],
    );
  }

  async listForUser(userId: number): Promise<WorkerHeartbeatStatus[]> {
    const rows = await this.repository.find({ where: { userId } });
    const now = Date.now();

    return rows.map((row) => ({
      name: row.workerName,
      lastSeenAt: row.lastSeenAt,
      isUp: isWorkerOnline(row.lastSeenAt, now),
    }));
  }

  // Removes a legacy worker's row from the list (it comes back by itself if that process keeps polling).
  async forget(userId: number, workerName: string): Promise<void> {
    await this.repository.delete({ userId, workerName });
  }
}
