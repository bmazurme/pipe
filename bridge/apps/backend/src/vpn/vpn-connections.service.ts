import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { UpdateVpnConnectionDto } from './dto/update-vpn-connection.dto';
import { VpnConnection } from './entities/vpn-connection.entity';

@Injectable()
export class VpnConnectionsService {
  constructor(
    @InjectRepository(VpnConnection)
    private readonly repository: Repository<VpnConnection>,
  ) {}

  // The very first connection ever added becomes active automatically —
  // otherwise nothing would be active yet and every status/sync call would
  // reject with "no active connection" the moment this ships, even for an
  // account that only ever has one.
  async create(
    name: string,
    panelUrl: string,
    panelApiToken: string,
    serverAddress: string,
  ): Promise<VpnConnection> {
    const isFirst = (await this.repository.count()) === 0;

    return this.repository.save(
      this.repository.create({
        name,
        panelUrl,
        panelApiToken,
        serverAddress,
        isActive: isFirst,
      }),
    );
  }

  // A connection that is a subscription link: nothing to ask a panel, the server is the host of the link in use.
  async createFromSubscription(
    name: string,
    subscriptionUrl: string,
    serverAddress: string,
  ): Promise<VpnConnection> {
    const isFirst = (await this.repository.count()) === 0;

    return this.repository.save(
      this.repository.create({
        name,
        kind: 'subscription',
        subscriptionUrl,
        panelUrl: '',
        panelApiToken: '',
        serverAddress,
        isActive: isFirst,
      }),
    );
  }

  async findAll(): Promise<VpnConnection[]> {
    return this.repository.find({ order: { id: 'ASC' } });
  }

  // panelUrl/panelApiToken are never read back to the frontend (see
  // VpnConnectionResponseDto), so an edit can't show the current value to
  // confirm before overwriting it — a field left out of `dto` entirely
  // (undefined, not an empty string) leaves that column untouched, same
  // convention as SecretsService.update.
  async update(
    id: number,
    dto: UpdateVpnConnectionDto,
  ): Promise<VpnConnection> {
    const connection = await this.findOne(id);
    const subscription = connection.kind === 'subscription';

    if (
      subscription &&
      (dto.panelUrl !== undefined || dto.panelApiToken !== undefined)
    ) {
      throw new BadRequestException(
        'Это подключение по ссылке подписки: у него нет панели',
      );
    }
    if (!subscription && dto.subscriptionUrl !== undefined) {
      throw new BadRequestException(
        'Это подключение через панель: ссылку подписки добавьте как новое подключение',
      );
    }

    if (dto.name !== undefined) connection.name = dto.name;
    if (dto.standby !== undefined) connection.standby = dto.standby;
    if (dto.subscriptionUrl !== undefined)
      connection.subscriptionUrl = dto.subscriptionUrl;
    if (dto.panelUrl !== undefined) connection.panelUrl = dto.panelUrl;
    if (dto.panelApiToken !== undefined)
      connection.panelApiToken = dto.panelApiToken;
    if (dto.serverAddress !== undefined)
      connection.serverAddress = dto.serverAddress;

    return this.repository.save(connection);
  }

  async findOne(id: number): Promise<VpnConnection> {
    const connection = await this.repository.findOneBy({ id });

    if (!connection) {
      throw new NotFoundException('VPN connection not found');
    }

    return connection;
  }

  // The connections whose links join the active one's in the tunnel (the active connection itself is never listed here).
  async findStandby(): Promise<VpnConnection[]> {
    return this.repository.find({
      where: { standby: true, isActive: false },
      order: { id: 'ASC' },
    });
  }

  async getActive(): Promise<VpnConnection> {
    const active = await this.repository.findOneBy({ isActive: true });

    if (!active) {
      throw new NotFoundException(
        'No active VPN connection is configured — add one and select it first',
      );
    }

    return active;
  }

  // Exactly one row is ever active — query builder, not a plain
  // repository.update({}, ...), since TypeORM refuses an update with empty
  // criteria (a deliberate guard against accidentally touching every row).
  async activate(id: number): Promise<void> {
    await this.findOne(id);

    await this.repository.manager.transaction(async (manager) => {
      await manager
        .createQueryBuilder()
        .update(VpnConnection)
        .set({ isActive: false })
        .where('"isActive" = true')
        .execute();

      await manager
        .createQueryBuilder()
        .update(VpnConnection)
        .set({ isActive: true })
        .where('id = :id', { id })
        .execute();
    });
  }

  async remove(id: number): Promise<void> {
    await this.repository.delete(id);
  }

  // Dedup state for the "panel unreachable" Telegram alert. Both methods are
  // conditional claims: concurrent status polls all read the same stale entity,
  // so only the call that actually flips the column (true) may send the message.
  async claimFailureAlert(id: number): Promise<boolean> {
    const result = await this.repository
      .createQueryBuilder()
      .update(VpnConnection)
      .set({ failureAlertedAt: () => 'now()' })
      .where('id = :id AND "failureAlertedAt" IS NULL', { id })
      .execute();
    return result.affected === 1;
  }

  async claimRecovery(id: number): Promise<boolean> {
    const result = await this.repository
      .createQueryBuilder()
      .update(VpnConnection)
      .set({ failureAlertedAt: null })
      .where('id = :id AND "failureAlertedAt" IS NOT NULL', { id })
      .execute();
    return result.affected === 1;
  }

  // The links of this connection could not be read: remembered from the first failure on (a later one does not move it).
  async markUnreadable(id: number): Promise<void> {
    await this.repository
      .createQueryBuilder()
      .update(VpnConnection)
      .set({ unreadableSince: () => 'now()' })
      .where('id = :id AND "unreadableSince" IS NULL', { id })
      .execute();
  }

  // Conditional claim, like claimFailureAlert: true only for the call that flips the column, and only once the silence is older than
  // `afterMs` — two processes (a restart's old and new container) cannot both send the message.
  async claimUnreadableAlert(id: number, afterMs: number): Promise<boolean> {
    const result = await this.repository
      .createQueryBuilder()
      .update(VpnConnection)
      .set({ unreadableAlertedAt: () => 'now()' })
      .where(
        `id = :id AND "unreadableSince" IS NOT NULL AND "unreadableAlertedAt" IS NULL
          AND "unreadableSince" <= now() - (:afterMs * interval '1 millisecond')`,
        { id, afterMs },
      )
      .execute();

    return result.affected === 1;
  }

  // The links were read again. `wasAlerted` says whether the owner was told it was unreadable, so the matching «readable again» goes out;
  // null when nothing was marked (the usual case — nothing to write).
  async clearUnreadable(
    id: number,
  ): Promise<{ name: string; wasAlerted: boolean } | null> {
    const row = await this.repository.findOneBy({ id });

    if (!row || (!row.unreadableSince && !row.unreadableAlertedAt)) return null;

    const result = await this.repository
      .createQueryBuilder()
      .update(VpnConnection)
      .set({ unreadableSince: null, unreadableAlertedAt: null })
      .where('id = :id', { id })
      .execute();

    return result.affected === 1
      ? { name: row.name, wasAlerted: !!row.unreadableAlertedAt }
      : null;
  }
}
