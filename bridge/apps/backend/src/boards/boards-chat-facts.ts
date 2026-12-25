import { Injectable, OnModuleInit } from '@nestjs/common';

import { SystemFactsSources } from '../chat/system-facts-sources';
import { DriftService } from './drift.service';

// The boards' part of the chat's system facts (A11): the drift view. Registered with the core's registry at start-up (CORE-SPLIT decision D2).
@Injectable()
export class BoardsChatFacts implements OnModuleInit {
  constructor(
    private readonly drift: DriftService,
    private readonly sources: SystemFactsSources,
  ) {}

  onModuleInit(): void {
    this.sources.registerDrift({
      view: (userId, now) => this.drift.view(userId, now),
    });
  }
}
