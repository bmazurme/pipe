import './common/boot-trace';
import './pg-timestamp-parser';

import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import helmet from 'helmet';

import { AppModule } from './app.module';
import { configureBodyParsers } from './config/body-parser.config';
import { configureCors } from './config/cors.config';
import { swaggerConfig } from './config/swagger.config';
import { resolveTrustProxy } from './config/trust-proxy';
import { bootTrace, startRuntimeMetrics } from './common/runtime-metrics';

async function bootstrap() {
  bootTrace('modules loaded');
  // Samples of the process itself (memory, event-loop delay, the container's memory) — every 10 s while it boots,
  // so a boot that hangs in a migration or in module init is not silent (RUNTIME_METRICS=off silences it).
  startRuntimeMetrics();
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // GitHub's webhook signature is an HMAC over the exact bytes it sent —
    // GithubWebhookController can't verify it from the re-serialized JSON body.
    rawBody: true,
  });
  bootTrace('application created');
  configureBodyParsers(app);

  // Production always sits behind a reverse proxy on the same host (see
  // deploy-bridge.yml's smoke-test comment: "proxy_pass must use 127.0.0.1,
  // not localhost") — without this, Express's req.ip is always the proxy's
  // own loopback address for every request, so ThrottlerGuard's per-IP
  // tracking would lump every real client into one shared bucket. 'loopback'
  // trusts X-Forwarded-For only from that one known hop, not from an
  // arbitrary client claiming any IP it likes. TRUST_PROXY overrides the hop
  // for a proxy that is not on loopback (see config/trust-proxy.ts).
  app
    .getHttpAdapter()
    .getInstance()
    .set('trust proxy', resolveTrustProxy(process.env.TRUST_PROXY));

  const configService = app.get(ConfigService);

  app.use(cookieParser());
  app.use(compression());
  app.use(helmet());

  configureCors(app);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  if (configService.get<string>('NODE_ENV') !== 'production') {
    const documentFactory = () =>
      SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api', app, documentFactory);
  }

  const port = configService.get<number>('PORT') ?? 3000;
  await app.listen(port);
  bootTrace(`listening on port ${port}`);
  logger.log(`Application is running on port ${port}`);
}
bootstrap();
