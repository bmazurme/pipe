import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ExternalHeartbeatService } from './external-heartbeat/external-heartbeat.service';

import { AuthModule } from './auth/auth.module';
import { ChatModule } from './chat/chat.module';
import { ContextModule } from './context/context.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { HabrModule } from './habr/habr.module';
import { VectorModule } from './vector/vector.module';
import { IncomeModule } from './income/income.module';
import { ImproveModule } from './improve/improve.module';
import { AlertRelayModule } from './alert-relay/alert-relay.module';
import { BoardsModule } from './boards/boards.module';
import { LabModule } from './lab/lab.module';
import { LogsModule } from './logs/logs.module';
import { SecurityModule } from './security/security.module';
import { LinksModule } from './links/links.module';
import { LeaderModule } from './leader/leader.module';
import { LoopModule } from './loop/loop.module';
import { OauthModule } from './oauth/oauth.module';
import { InboxModule } from './inbox/inbox.module';
import { QuestionsModule } from './questions/questions.module';
import { PromoModule } from './promo/promo.module';
import { PurgeModule } from './purge/purge.module';
import { PoolsModule } from './pools/pools.module';
import { ReportsReleaseModule } from './reports-release/reports-release.module';
import { ReportsSettingsModule } from './reports-settings/reports-settings.module';
import { SecretsModule } from './secrets/secrets.module';
import { TasksModule } from './tasks/tasks.module';
import { StorageModule } from './storage/storage.module';
import { TimeModule } from './time/time.module';
import { UsageModule } from './usage/usage.module';
import { UsersModule } from './users/users.module';
import { RouterModule } from './router/router.module';
import { TunnelModule } from './tunnel/tunnel.module';
import { VpnModule } from './vpn/vpn.module';
import { RotationModule } from './rotation/rotation.module';
import { TelegramModule } from './telegram/telegram.module';
import { WorkerModule } from './worker/worker.module';

import { TypeOrmModuleConfig } from './config/type-orm.config';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    // Global default — generous enough for legitimate polling: a single
    // browser with Worker+Chat+Storage all open at once peaks around 70-80
    // req/min, a single worker process's job+chat claim loop around 12/min.
    // AuthController overrides this with a much stricter 'default' throttle
    // of its own (see its class decorator) for the genuinely low-frequency,
    // brute-forceable routes (refresh, api-key creation) — JwtOrApiKeyGuard
    // routes (worker/chat claim, job/file/chat lists) stay on this looser
    // limit deliberately, since that's where all the real polling traffic
    // already lives and a stricter cap there would throttle normal use.
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 300 }],
    }),
    TypeOrmModuleConfig,
    AuthModule,
    ChatModule,
    ContextModule,
    DashboardModule,
    ImproveModule,
    HabrModule,
    VectorModule,
    IncomeModule,
    LabModule,
    AlertRelayModule,
    BoardsModule,
    RotationModule,
    LogsModule,
    SecurityModule,
    LinksModule,
    LeaderModule,
    LoopModule,
    OauthModule,
    PromoModule,
    PurgeModule,
    QuestionsModule,
    InboxModule,
    UsageModule,
    ReportsReleaseModule,
    PoolsModule,
    ReportsSettingsModule,
    SecretsModule,
    TasksModule,
    StorageModule,
    TimeModule,
    UsersModule,
    VpnModule,
    TunnelModule,
    RouterModule,
    WorkerModule,
    // NotifyService, for the heartbeat's own «it does not get through» message. Last on purpose: where a module is first imported decides the
    // order of the routes in the generated OpenAPI file.
    TelegramModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    ExternalHeartbeatService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
