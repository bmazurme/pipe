import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import type { KeyProbeResultDto, KeyProbeTargetDto } from './dto/key-probe.dto';
import {
  PROBE_BATCH,
  PROBE_CLAIM_MS,
  PROBE_EVERY_MS,
  probeUsable,
} from './provider-key-probe';
import type { CreateProviderCredentialDto } from './dto/create-provider-credential.dto';
import { ClaimedProviderDto } from './dto/provider-credential-response.dto';
import {
  PROVIDER_MODELS,
  ProviderCredential,
  type ProviderModel,
} from './entities/provider-credential.entity';

// Header names are case-insensitive and values are text; anything else is dropped rather than sent as "[object Object]".
function cleanHeaders(
  raw: Record<string, unknown> | undefined,
): Record<string, string> | null {
  const entries = Object.entries(raw ?? {})
    .filter(
      ([name, value]) =>
        /^[A-Za-z0-9-]{1,64}$/.test(name) &&
        typeof value === 'string' &&
        value.length <= 500,
    )
    .map(([name, value]) => [name, value as string] as const);

  return entries.length ? Object.fromEntries(entries) : null;
}

function numberOrNull(
  value: string | number | null | undefined,
): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function toDecimal(value: number | undefined): string | null {
  return value === undefined ? null : String(value);
}

export function isProviderModel(value: string): value is ProviderModel {
  return (PROVIDER_MODELS as readonly string[]).includes(value);
}

@Injectable()
export class ProviderCredentialsService {
  constructor(
    @InjectRepository(ProviderCredential)
    private readonly repository: Repository<ProviderCredential>,
  ) {}

  async create(
    userId: number,
    input: CreateProviderCredentialDto,
  ): Promise<ProviderCredential> {
    // «gpt» runs on the ChatGPT plan through a Codex sign-in (codex-credentials), never on an API key.
    if (input.provider === 'gpt') {
      throw new BadRequestException(
        'GPT работает на подписке ChatGPT через вход Codex, а не по API-ключу: загрузите auth.json на странице Worker → «Codex (подписка ChatGPT)»',
      );
    }

    const custom = input.provider === 'custom';
    const authScheme = custom ? (input.authScheme ?? 'bearer') : 'bearer';
    const apiKey = input.apiKey?.trim() ?? '';
    const baseUrl = input.baseUrl?.trim().replace(/\/+$/, '') || null;
    const model = input.model?.trim() || null;

    if (apiKey === '' && !(custom && authScheme === 'none')) {
      throw new BadRequestException('apiKey is required');
    }
    if (custom && (baseUrl === null || model === null)) {
      throw new BadRequestException(
        'A custom model needs an address (baseUrl) and a model name',
      );
    }

    return this.repository.save(
      this.repository.create({
        userId,
        provider: input.provider,
        name: input.name.trim(),
        apiKey,
        baseUrl,
        model,
        ...(custom
          ? {
              route: input.route ?? 'auto',
              authScheme,
              extraHeaders: cleanHeaders(input.extraHeaders),
              timeoutSec: input.timeoutSec ?? null,
              supportsTools: input.supportsTools ?? true,
              stream: input.stream ?? false,
              priceInPerMTok: toDecimal(input.priceInPerMTok),
              priceOutPerMTok: toDecimal(input.priceOutPerMTok),
              preset: input.preset?.trim() || null,
              allowedWorkerIds: input.allowedWorkerIds?.length
                ? input.allowedWorkerIds
                : null,
            }
          : {}),
      }),
    );
  }

  // Oldest first: the first one added is a provider's default.
  async findAllByUser(userId: number): Promise<ProviderCredential[]> {
    return this.repository.find({ where: { userId }, order: { id: 'ASC' } });
  }

  async remove(id: number, userId: number): Promise<void> {
    const result = await this.repository.delete({ id, userId });

    if (!result.affected) {
      throw new NotFoundException('Provider credential not found');
    }
  }

  // Does this account have the credential, and is it for this provider? Used when a job names one at launch.
  async existsFor(
    id: number,
    userId: number,
    provider: ProviderModel,
  ): Promise<boolean> {
    return this.repository.existsBy({ id, userId, provider });
  }

  // How many keys the account has for each provider — the launch form warns when the chosen model has none.
  async countsByProvider(
    userId: number,
  ): Promise<Record<ProviderModel, number>> {
    const rows = await this.repository.find({
      where: { userId },
      select: { provider: true },
    });
    const counts: Record<ProviderModel, number> = {
      gpt: 0,
      deepseek: 0,
      qwen: 0,
      custom: 0,
    };

    for (const row of rows) counts[row.provider] += 1;

    return counts;
  }

  // The account's keys for a provider, oldest first, and the first one the daily probe has not marked as refused or out of money
  // (provider-key-probe.ts, probeUsable): a key that ran dry used to stay the default for good, so every run failed with 429 while a
  // second, working key sat unused. When every key is marked dead the oldest is still handed over — the probe can be a day stale and a
  // top-up is picked up by the next probe, so refusing to try would only make the outage longer.
  private async firstUsableKey(
    userId: number,
    provider: ProviderModel,
  ): Promise<ProviderCredential | null> {
    const keys = await this.repository.find({
      where: { userId, provider },
      order: { id: 'ASC' },
    });

    return keys.find((key) => probeUsable(key.probeStatus)) ?? keys[0] ?? null;
  }

  // The one place the raw key leaves this service: the credential the job named, else the account's first usable one for the
  // provider. Null when there is none (the worker then falls back to its own environment, as before). A custom key has no
  // "first": which server to talk to is the job's choice, so without one there is nothing to hand over.
  async resolveForJob(
    userId: number,
    model: string,
    credentialId: number | null,
  ): Promise<ClaimedProviderDto | null> {
    // «gpt» has no API-key path any more (it runs through Codex, see codex-models.ts): a key stored for it earlier is never handed out.
    if (!isProviderModel(model) || model === 'gpt') {
      return null;
    }

    const credential =
      credentialId !== null
        ? await this.repository.findOneBy({
            id: credentialId,
            userId,
            provider: model,
          })
        : null;
    const chosen =
      credential ??
      (model === 'custom' ? null : await this.firstUsableKey(userId, model));

    if (!chosen) return null;

    return {
      apiKey: chosen.apiKey,
      baseUrl: chosen.baseUrl,
      model: chosen.model,
      ...(chosen.provider === 'custom'
        ? {
            route: chosen.route,
            authScheme: chosen.authScheme,
            ...(chosen.extraHeaders
              ? { extraHeaders: chosen.extraHeaders }
              : {}),
            timeoutSec: chosen.timeoutSec,
            supportsTools: chosen.supportsTools,
            stream: chosen.stream,
            priceInPerMTok: numberOrNull(chosen.priceInPerMTok),
            priceOutPerMTok: numberOrNull(chosen.priceOutPerMTok),
          }
        : {}),
    };
  }

  // The keys of this account that are due for their daily liveness probe, handed to the worker that asks (and so able to reach them: a key limited
  // to other workers is not offered). Marked as handed out first, so a second worker polling a moment later gets other keys, or none.
  async dueProbes(
    userId: number,
    workerId: number | undefined,
    now: Date = new Date(),
  ): Promise<KeyProbeTargetDto[]> {
    // One statement claims and returns only ids: no encrypted column is read, and SKIP LOCKED plus the conditional WHERE mean two
    // overlapping fetches never get the same key. The rule is the same as probeDue (provider-key-probe.ts).
    const raw: unknown = await this.repository.query(
      `UPDATE provider_credentials SET "probeClaimedAt" = $2
       WHERE id IN (
         SELECT id FROM provider_credentials
         WHERE "userId" = $1
           AND provider <> 'gpt'
           AND ("probeClaimedAt" IS NULL OR "probeClaimedAt" <= $3)
           AND ("probedAt" IS NULL OR "probedAt" <= $4)
           AND ("allowedWorkerIds" IS NULL OR ($5::int IS NOT NULL AND $5::int = ANY("allowedWorkerIds")))
         ORDER BY id
         LIMIT $6
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id`,
      [
        userId,
        now,
        new Date(now.getTime() - PROBE_CLAIM_MS),
        new Date(now.getTime() - PROBE_EVERY_MS),
        workerId ?? null,
        PROBE_BATCH,
      ],
    );
    // TypeORM's postgres driver answers an UPDATE as [rows, affected]; accept a bare row list too.
    const claimed = (
      Array.isArray(raw) && Array.isArray(raw[0]) ? raw[0] : raw
    ) as Array<{ id: number }>;
    const ids = Array.isArray(claimed) ? claimed.map((row) => row.id) : [];

    if (ids.length === 0) return [];

    const due = (await this.repository.findBy({ id: In(ids) })).sort(
      (left, right) => left.id - right.id,
    );

    return due.map((row) => ({
      id: row.id,
      provider: row.provider,
      apiKey: row.apiKey,
      baseUrl: row.baseUrl,
      model: row.model,
      route: row.route,
      authScheme: row.authScheme,
      extraHeaders: row.extraHeaders,
      timeoutSec: row.timeoutSec,
    }));
  }

  // What a worker found. Best-effort on its side; a result for a key that is gone (deleted meanwhile) is simply dropped.
  async recordProbe(
    id: number,
    userId: number,
    result: KeyProbeResultDto,
    now: Date = new Date(),
  ): Promise<void> {
    await this.repository.update(
      { id, userId },
      {
        probedAt: now,
        probeClaimedAt: null,
        probeStatus: result.status,
        probeNote: result.note?.trim().slice(0, 200) || null,
      },
    );
  }

  // What the claim and the launch checks need to know about the key a custom job names; null when it is not the owner's.
  async findForCheck(
    id: number,
    userId: number,
  ): Promise<Pick<
    ProviderCredential,
    'id' | 'provider' | 'allowedWorkerIds'
  > | null> {
    return this.repository.findOne({
      where: { id, userId },
      select: { id: true, provider: true, allowedWorkerIds: true },
    });
  }
}
