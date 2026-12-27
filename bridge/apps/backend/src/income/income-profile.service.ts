import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';

import { IncomeAsset } from './entities/income-asset.entity';
import type { AnonymizePreview } from './income-anonymize';
import { IncomeService } from './income.service';
import { IncomeProfileSources, type OwnerProfile } from './profile-sources';
import { profileText } from './profile-text';

export interface SourceStatus {
  name: string;
  /** ok = answered with a profile; empty = answered, no profile yet; failed = could not be read; standby = not asked, an earlier one answered. */
  state: 'ok' | 'empty' | 'failed' | 'standby';
  error: string | null;
}

export interface ProfileView {
  /** The source whose profile is used (the first that answered), null = none. */
  usedSource: string | null;
  profile: OwnerProfile | null;
  sources: SourceStatus[];
  /** The text a model will be given, after the dictionary — and whether it would be refused. */
  preview: AnonymizePreview;
}

// The owner's profile for the models of the later stages (INCOME-PLAN.md, stage 2). Pool: the registered sources in order (Vector), the first that
// answers with a profile is used; each one that fails is named on the page. The owner's own text and the assets are always part of it, so with every
// source down the profile is thinner, never empty — and never silently: the page shows which source failed and why.
@Injectable()
export class IncomeProfileService {
  private readonly logger = new Logger(IncomeProfileService.name);

  constructor(
    private readonly sources: IncomeProfileSources,
    private readonly income: IncomeService,
    @InjectRepository(IncomeAsset)
    private readonly assets: Repository<IncomeAsset>,
  ) {}

  async view(): Promise<ProfileView> {
    const statuses: SourceStatus[] = [];
    let used: { name: string; profile: OwnerProfile } | null = null;

    for (const source of this.sources.list()) {
      if (used) {
        statuses.push({ name: source.name, state: 'standby', error: null });
        continue;
      }

      try {
        const profile = await source.read();

        if (profile && profile.skills.length > 0) {
          used = { name: source.name, profile };
          statuses.push({ name: source.name, state: 'ok', error: null });
        } else {
          statuses.push({ name: source.name, state: 'empty', error: null });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        this.logger.warn(`Profile source «${source.name}» failed: ${message}`);
        statuses.push({ name: source.name, state: 'failed', error: message });
      }
    }

    const text = await this.text(used);

    return {
      usedSource: used?.name ?? null,
      profile: used?.profile ?? null,
      sources: statuses,
      preview: (await this.income.anonymizer()).preview(text),
    };
  }

  // The profile text with the real words, for a prompt that IncomeLlmService anonymises as a whole before it leaves.
  async profileText(): Promise<string> {
    const view = await this.view();

    return this.text(
      view.usedSource && view.profile
        ? { name: view.usedSource, profile: view.profile }
        : null,
    );
  }

  // The same text after the dictionary. Throws NotAnonymizedError when a dictionary word survived.
  async forLlm(): Promise<string> {
    return (await this.income.anonymizer()).toLlm(await this.profileText());
  }

  private async text(
    source: { name: string; profile: OwnerProfile } | null,
  ): Promise<string> {
    const settings = await this.income.settings();
    const assets = await this.assets.find({
      where: { status: Not('archived') },
      order: { id: 'ASC' },
    });

    return profileText({
      source,
      ownText: settings.profileText,
      hoursPerWeek: settings.hoursPerWeek,
      assets,
    });
  }
}
