import type { WorkerBridgeClient, RemoteJob } from './bridgeClient.js';
import type { ChatBridgeClient, ClaimedChatTurn } from './chatBridgeClient.js';
import type { WorkerConfig } from './config.js';
import { applyRemoteConfig, WorkerRevokedError, type RemoteWorkerConfig } from './remoteConfig.js';
import type { Session } from './session.js';

// The worker's poll loop with everything it touches injected, so what it does when a worker is paused, deleted or loses
// bridge for a moment is tested rather than assumed.
export interface LoopDeps {
  baseConfig: WorkerConfig;
  signal: AbortSignal;
  // Who the process is when it starts (null = not enrolled and asked to stop before it was).
  initialSession: Session | null;
  // Waits for an enrolment after the key was revoked.
  waitForSession: () => Promise<Session | null>;
  makeClients: (session: Session) => { client: WorkerBridgeClient; chatClient: ChatBridgeClient };
  fetchRemoteConfig: (key: string) => Promise<RemoteWorkerConfig>;
  forgetRevokedKey: () => void;
  processJob: (client: WorkerBridgeClient, job: RemoteJob, config: WorkerConfig) => Promise<void>;
  processChatTurn: (chatClient: ChatBridgeClient, turn: ClaimedChatTurn, config: WorkerConfig) => Promise<void>;
  withHeartbeat: <T>(client: WorkerBridgeClient, workerName: string, work: () => Promise<T>) => Promise<T>;
  // Capabilities the worker has but cannot use right now (Fusion closed); absent = nothing to report.
  unavailableCapabilities?: () => Promise<string[]>;
  sleep: (ms: number) => Promise<void>;
  log: {
    info: (obj: object, msg: string) => void;
    warn: (obj: object, msg: string) => void;
    error: (obj: object, msg: string) => void;
  };
}

// The worker as bridge knows it: its own name and, for a managed worker, the owner's settings from the Worker page
// (applied before every poll). A legacy worker keeps what the environment says.
export function configFor(baseConfig: WorkerConfig, session: Session, remote: RemoteWorkerConfig | null): WorkerConfig {
  const base: WorkerConfig = { ...baseConfig, workerName: session.name };

  // A managed worker's key only reaches worker routes: the tools that look at jobs and Storage need a personal API key. The chat tools bridge serves itself
  // (A11) do not, so a managed worker keeps whatever WORKER_CHAT_TOOLS says and asks bridge for them.
  return session.mode === 'managed'
    ? { ...(remote ? applyRemoteConfig(base, remote) : base), bridgeApiKey: session.key, chatToolsViaBridge: true }
    : base;
}

// A VPN is part of this worker's settings (a pool, a single link, cold standby links, or its tunnel was reported down): a job taken without
// the tunnel would reach the model provider directly.
function usesVpn(remote: RemoteWorkerConfig): boolean {
  return Boolean(remote.vpnDown || remote.vpnLink || (remote.vpnLinks?.length ?? 0) > 0 || (remote.vpnStandbyLinks?.length ?? 0) > 0);
}

export async function runLoop(deps: LoopDeps): Promise<void> {
  const { baseConfig, signal, log } = deps;
  let session = deps.initialSession;
  let vpnDownLogged = false;
  let staleSettingsLogged = false;
  let chatOnlyLogged = false;
  // The last settings that were fetched successfully. A failed fetch leaves `remote` empty, but the safety gates below (paused, VPN) must still
  // be judged on what bridge last said — not waved through because the question could not be asked.
  let lastRemote: RemoteWorkerConfig | null = null;
  let config = session ? configFor(baseConfig, session, null) : baseConfig;
  let clients = session ? deps.makeClients(session) : undefined;

  if (session) {
    log.info({ workerName: session.name, mode: session.mode, pollIntervalSec: config.pollIntervalSec }, 'pipe-worker ready');
  }

  while (!signal.aborted && session && clients) {
    let remote: RemoteWorkerConfig | null = null;
    let fetchFailed = false;

    if (session.mode === 'managed') {
      try {
        remote = await deps.fetchRemoteConfig(session.key);
        lastRemote = remote;
        config = configFor(baseConfig, session, remote);
      } catch (error) {
        if (error instanceof WorkerRevokedError) {
          log.warn({}, 'bridge no longer accepts this worker (deleted or reconnected on the Worker page) — waiting for a new enrolment');
          deps.forgetRevokedKey();
          session = await deps.waitForSession();

          if (session) {
            config = configFor(baseConfig, session, null);
            clients = deps.makeClients(session);
            lastRemote = null;
          }
          continue;
        }

        // bridge unreachable (or just slow) for a moment: carry on with the last settings — but only where that is safe, see below
        fetchFailed = true;
        log.warn({ err: error }, 'could not fetch settings from bridge — using the last ones');
      }
    }

    // What this pass is judged on: the settings just fetched, else the last good ones.
    const settings = remote ?? lastRemote;

    if (fetchFailed) {
      // The pause and VPN gates below only exist for settings that were read. After a failed fetch a claim could still go through (bridge slow,
      // not down), so a worker the owner paused or whose tunnel is needed would take a job it must not. Fail closed:
      //  - never fetched yet (first pass, or just enrolled again): nothing is known about the pause or the VPN — take nothing until a fetch works;
      //  - a VPN is set: its state cannot be re-checked without the fetch (vpnDown is worked out inside it) — take nothing;
      //  - otherwise (no VPN, not paused) carry on with the last settings, as before.
      if (!settings || usesVpn(settings)) {
        if (!staleSettingsLogged) {
          staleSettingsLogged = true;
          log.warn({}, settings ? 'settings could not be fetched and a VPN is set — taking no jobs until they can be' : 'settings could not be fetched yet — taking no jobs until they can be');
        }
        await deps.sleep(config.pollIntervalSec * 1000);
        continue;
      }
    } else if (staleSettingsLogged) {
      staleSettingsLogged = false;
      log.info({}, 'settings fetched again — taking jobs again');
    }

    // Paused on the Worker page: stays connected (the settings fetch above is its sign of life), takes nothing. Judged on the last good
    // settings too, so a failed fetch does not un-pause a worker.
    if (settings && !settings.enabled) {
      await deps.sleep(config.pollIntervalSec * 1000);
      continue;
    }

    // A VPN is set for this worker but its tunnel is not up: a job would reach the model provider directly and fail (or leak the
    // address of this machine to a provider that must not see it). Stay connected, take nothing, until the tunnel is back.
    if (remote?.vpnDown) {
      if (!vpnDownLogged) {
        vpnDownLogged = true;
        log.warn({}, 'the VPN tunnel is down — taking no jobs until it is back');
      }
      await deps.sleep(config.pollIntervalSec * 1000);
      continue;
    }
    if (vpnDownLogged) {
      vpnDownLogged = false;
      log.info({}, 'the VPN tunnel is back — taking jobs again');
    }

    let job: RemoteJob | null = null;
    // «Chat only» on the Worker page: no job is asked for (bridge would refuse one anyway). Judged on the last good settings too,
    // so a failed fetch does not suddenly make a small machine take an `npm install`.
    const jobsOff = settings?.jobsEnabled === false;

    if (jobsOff !== chatOnlyLogged) {
      chatOnlyLogged = jobsOff;
      log.info({}, jobsOff ? 'chat only (jobs are switched off on the Worker page) — taking chat turns, no jobs' : 'jobs are switched on again — taking jobs');
    }

    if (!jobsOff) {
      try {
        const unavailable = deps.unavailableCapabilities ? await deps.unavailableCapabilities().catch(() => []) : [];

        job = await clients.client.claim(config.workerName, unavailable);
      } catch (error) {
        log.error({ err: error }, 'job poll failed');
      }
    }

    if (job) {
      try {
        await deps.processJob(clients.client, job, config);
      } catch (error) {
        log.error({ err: error }, 'job processing failed');
      }
      continue;
    }

    if (signal.aborted) break;

    let turn: ClaimedChatTurn | null = null;

    if (!settings || settings.chatEnabled) {
      try {
        turn = await clients.chatClient.claim();
      } catch (error) {
        log.error({ err: error }, 'chat poll failed');
      }
    }

    if (turn) {
      const claimedTurn = turn;
      const { client, chatClient } = clients;

      try {
        await deps.withHeartbeat(client, config.workerName, () => deps.processChatTurn(chatClient, claimedTurn, config));
      } catch (error) {
        log.error({ err: error }, 'chat turn processing failed');
      }
    } else {
      await deps.sleep(config.pollIntervalSec * 1000);
    }
  }
}
