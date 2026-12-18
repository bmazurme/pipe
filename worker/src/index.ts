#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.js';
import { verifyRunAs } from './modelRunners/claudeRunner.js';
import { restrictStateDir } from './stateDirMode.js';
import { processChatTurn } from './chatTurn.js';
import { withHeartbeat } from './heartbeat.js';
import { processJob } from './jobRunner.js';
import { logger } from './logger.js';
import { makeUnavailableCapabilities } from './fusion/ready.js';
import { runLoop } from './loop.js';
import { waitForSession } from './session.js';
import { sleep } from './sleep.js';
import { workerVersion } from './version.js';
import { KeyProbe } from './keyProbe.js';
import { LimitsProbe } from './limitsProbe.js';
import { TunnelProbe } from './tunnelProbe.js';
import { VpnTunnel } from './vpn/tunnel.js';
import { buildLoopDeps } from './wiring.js';
import { resolveFileSecrets, SECRET_ENV_KEYS } from './secrets.js';

// Aborted on SIGTERM/SIGINT: the main loop stops claiming and a running job is failed with a clear reason.
const shutdown = new AbortController();
// A second signal while a grace period is running: stop the current job at once.
const forceShutdown = new AbortController();

async function main(): Promise<void> {
  resolveFileSecrets(process.env, SECRET_ENV_KEYS);
  const baseConfig = loadConfig();
  // Fail loudly rather than silently run job code as the worker's own user.
  if (baseConfig.runAs) {
    verifyRunAs(baseConfig.runAs);
    // What this process creates (the unpacked parcel, the result files it reads back) is shared with the group of the other user, and what the other
    // user creates the worker must be able to delete: group-writable by default (sudoers sets the same umask for the runner, see the Dockerfile).
    process.umask(0o002);
    // The runner must not get into the state directory (key, VPN config), whatever mode an older volume left on it.
    const mode = restrictStateDir(baseConfig.stateDir);

    if (mode === 'tightened') logger.info({ stateDir: baseConfig.stateDir }, 'state directory restricted to its owner');
  }

  logger.info(
    { bridgeApiUrl: baseConfig.bridgeApiUrl, stateDir: baseConfig.stateDir, mode: baseConfig.bridgeApiKey ? 'api-key (legacy)' : 'enrolment' },
    'pipe-worker starting',
  );

  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      if (shutdown.signal.aborted) {
        logger.info({ signal: sig }, 'second signal, stopping at once');
        forceShutdown.abort();
        return;
      }
      logger.info({ signal: sig, graceSec: baseConfig.shutdownGraceSec }, 'shutting down');
      shutdown.abort();
    });
  }

  // The worker's own VPN, when one is set on the Worker page (needs the xray binary the image ships).
  const vpn = new VpnTunnel({
    dir: baseConfig.stateDir,
    xrayBin: process.env.XRAY_BIN,
    fingerprint: process.env.WORKER_VPN_FINGERPRINT,
    log: logger,
  });
  const sessionDeps = { version: workerVersion(), log: logger };
  const waitForEnrolment = () => waitForSession(baseConfig, sessionDeps, sleep, shutdown.signal);

  await runLoop(
    buildLoopDeps({
      baseConfig,
      signal: shutdown.signal,
      initialSession: await waitForEnrolment(),
      waitForEnrolment,
      processJob: (client, job, config, signal) => processJob(client, job, config, { shutdown: signal, forceShutdown: forceShutdown.signal }),
      processChatTurn: (chatClient, turn, config, signal) => processChatTurn(chatClient, turn, config, { shutdown: signal }),
      withHeartbeat,
      unavailableCapabilities: makeUnavailableCapabilities(),
      sleep,
      log: logger,
      vpn,
      vpnRequired: !['0', 'off', 'false'].includes((process.env.WORKER_VPN_REQUIRED ?? '').trim().toLowerCase()),
      limitsProbe: new LimitsProbe({ apiUrl: baseConfig.bridgeApiUrl, workDir: baseConfig.workDir, log: logger }),
      // Requests through the tunnel, reported to bridge's «Каналы связи» tile (WORKER_E2E_PROBE=off to switch off).
      // Is a stored provider key still alive (not revoked, not out of money)? One tiny request per key a day, through the same route a job would take (WORKER_KEY_PROBE=off to switch off).
      keyProbe: (process.env.WORKER_KEY_PROBE ?? '').trim().toLowerCase() === 'off' ? undefined : new KeyProbe({ apiUrl: baseConfig.bridgeApiUrl, log: logger }),
      tunnelProbe: (process.env.WORKER_E2E_PROBE ?? '').trim().toLowerCase() === 'off' ? undefined : new TunnelProbe({ apiUrl: baseConfig.bridgeApiUrl, log: logger }),
    }),
  );

  vpn.stop();
  logger.info('pipe-worker stopped');
  process.exit(0);
}

// Guards against running main() as a side effect of a test file importing
// this module — only run it when this file is the actual process entry
// point (`node dist/index.js`).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    logger.fatal({ err }, 'pipe-worker crashed');
    process.exit(1);
  });
}
