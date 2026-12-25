import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { RemoteJob } from './bridgeClient.js';
import type { ClaimedChatTurn } from './chatBridgeClient.js';
import type { WorkerConfig } from './config.js';
import { configFor, runLoop, type LoopDeps } from './loop.js';
import { WorkerRevokedError, type RemoteWorkerConfig } from './remoteConfig.js';
import type { Session } from './session.js';

const baseConfig: WorkerConfig = {
  bridgeApiUrl: 'https://bridge.example.com',
  stateDir: '/state',
  pollIntervalSec: 10,
  workDir: '/work',
  workerName: 'from-env',
  jobTimeoutSec: 1800,
  chatTools: 'read',
  proxyUrl: 'http://vpn:1080',
};

const legacy: Session = { mode: 'legacy', key: 'brk_k', name: 'old-host' };
const managed: Session = { mode: 'managed', key: 'brw_k', name: 'green' };

const remote = (over: Partial<RemoteWorkerConfig> = {}): RemoteWorkerConfig => ({
  id: 5,
  name: 'green',
  enabled: true,
  models: null,
  pollIntervalSec: 3,
  jobTimeoutSec: 600,
  proxyUrl: null,
  chatEnabled: true,
  ...over,
});

const job = { id: 1, model: 'gpt', status: 'claimed' } as unknown as RemoteJob;
const turn = { messageId: 9, chatId: 2, model: 'gpt', history: [] } as unknown as ClaimedChatTurn;

// A scripted run: each loop pass consumes one entry of every queue; when `passes` run out the loop is told to stop.
function harness(options: {
  session: Session | null;
  jobs?: (RemoteJob | null | Error)[];
  turns?: (ClaimedChatTurn | null | Error)[];
  remotes?: (RemoteWorkerConfig | Error)[];
  passes: number;
  unavailable?: string[];
  sessionAfterRevoke?: Session | null;
}) {
  const controller = new AbortController();
  const events: string[] = [];
  const claimNames: string[] = [];
  const claimUnavailable: (string[] | undefined)[] = [];
  const configsSeen: WorkerConfig[] = [];
  let pass = 0;
  const next = <T>(queue: T[] | undefined, fallback: T): T => (queue && queue.length > 0 ? (queue.shift() as T) : fallback);
  const jobs = [...(options.jobs ?? [])];
  const turns = [...(options.turns ?? [])];
  const remotes = [...(options.remotes ?? [])];

  const tick = () => {
    pass += 1;
    if (pass >= options.passes) controller.abort();
  };

  const deps: LoopDeps = {
    baseConfig,
    signal: controller.signal,
    initialSession: options.session,
    waitForSession: async () => {
      events.push('wait-for-enrolment');

      return options.sessionAfterRevoke ?? null;
    },
    makeClients: (session) => {
      events.push(`clients:${session.key}`);

      return {
        client: {
          claim: async (name: string, unavailable?: string[]) => {
            claimNames.push(name);
            claimUnavailable.push(unavailable);
            events.push('claim-job');
            const value = next<RemoteJob | null | Error>(jobs, null);
            if (value instanceof Error) throw value;
            return value;
          },
        } as never,
        chatClient: {
          claim: async () => {
            events.push('claim-chat');
            const value = next<ClaimedChatTurn | null | Error>(turns, null);
            if (value instanceof Error) throw value;
            return value;
          },
        } as never,
      };
    },
    fetchRemoteConfig: async () => {
      events.push('fetch-config');
      const value = next<RemoteWorkerConfig | Error>(remotes, remote());
      if (value instanceof Error) throw value;
      return value;
    },
    forgetRevokedKey: () => {
      events.push('forget-key');
    },
    processJob: async (_client, _job, config) => {
      events.push('process-job');
      configsSeen.push(config);
      tick();
    },
    processChatTurn: async (_chat, _turn, config) => {
      events.push('process-chat');
      configsSeen.push(config);
    },
    withHeartbeat: async (_client, name, work) => {
      events.push(`heartbeat:${name}`);
      const result = await work();
      tick();
      return result;
    },
    ...(options.unavailable ? { unavailableCapabilities: async () => options.unavailable as string[] } : {}),
    sleep: async (ms) => {
      events.push(`sleep:${ms}`);
      tick();
    },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  };

  return { deps, events, claimNames, claimUnavailable, configsSeen };
}

describe('configFor', () => {
  it('a legacy worker keeps what the environment says (its own name aside)', () => {
    const config = configFor(baseConfig, legacy, null);

    assert.equal(config.workerName, 'old-host');
    assert.equal(config.chatTools, 'read');
    assert.equal(config.chatToolsViaBridge, undefined);
    assert.equal(config.pollIntervalSec, 10);
  });

  it('a managed worker takes the page’s settings, and asks bridge for the chat tools (its own key cannot reach the older ones)', () => {
    const config = configFor(baseConfig, managed, remote());

    assert.equal(config.pollIntervalSec, 3);
    assert.equal(config.jobTimeoutSec, 600);
    assert.equal(config.chatTools, 'read');
    assert.equal(config.chatToolsViaBridge, true);
    assert.equal(config.bridgeApiKey, 'brw_k');
    assert.equal(config.proxyUrl, 'http://vpn:1080');
  });
});

describe('runLoop and unavailable capabilities', () => {
  it('reports fusion as unavailable when Fusion is unreachable', async () => {
    const h = harness({ session: legacy, passes: 1, unavailable: ['fusion'] });

    await runLoop(h.deps);

    assert.deepEqual(h.claimUnavailable[0], ['fusion']);
  });

  it('sends nothing when Fusion is reachable', async () => {
    const h = harness({ session: legacy, passes: 1, unavailable: [] });

    await runLoop(h.deps);

    assert.deepEqual(h.claimUnavailable[0], []);
  });
});

describe('runLoop', () => {
  it('does nothing when the process was stopped before it was enrolled', async () => {
    const h = harness({ session: null, passes: 1 });

    await runLoop(h.deps);

    assert.deepEqual(h.events, []);
  });

  it('a legacy worker claims jobs and never asks bridge for settings', async () => {
    const h = harness({ session: legacy, jobs: [job], passes: 2 });

    await runLoop(h.deps);

    assert.ok(!h.events.includes('fetch-config'));
    assert.deepEqual(h.events.slice(0, 3), ['clients:brk_k', 'claim-job', 'process-job']);
    assert.equal(h.claimNames[0], 'old-host');
  });

  it('with nothing queued it tries a chat turn, then sleeps one poll interval', async () => {
    const h = harness({ session: legacy, passes: 1 });

    await runLoop(h.deps);

    assert.deepEqual(h.events, ['clients:brk_k', 'claim-job', 'claim-chat', 'sleep:10000']);
  });

  it('a chat turn runs under a heartbeat, so the worker does not look dead during a long reply', async () => {
    const h = harness({ session: legacy, turns: [turn], passes: 1 });

    await runLoop(h.deps);

    assert.deepEqual(h.events.slice(-3), ['claim-chat', 'heartbeat:old-host', 'process-chat']);
  });

  it('a managed worker fetches its settings before every poll and polls at the interval the page set', async () => {
    const h = harness({ session: managed, remotes: [remote({ pollIntervalSec: 4 })], passes: 1 });

    await runLoop(h.deps);

    assert.deepEqual(h.events, ['clients:brw_k', 'fetch-config', 'claim-job', 'claim-chat', 'sleep:4000']);
  });

  it('the settings fetched on this pass are the ones the job runs with', async () => {
    const h = harness({ session: managed, jobs: [job], remotes: [remote({ jobTimeoutSec: 90 })], passes: 1 });

    await runLoop(h.deps);

    assert.equal(h.configsSeen[0].jobTimeoutSec, 90);
    assert.equal(h.claimNames[0], 'green');
  });

  it('a paused worker takes nothing — not even a chat turn — and just waits', async () => {
    const h = harness({ session: managed, remotes: [remote({ enabled: false })], jobs: [job], turns: [turn], passes: 1 });

    await runLoop(h.deps);

    assert.deepEqual(h.events, ['clients:brw_k', 'fetch-config', 'sleep:3000']);
  });

  it('with chat switched off for it, it never claims a chat turn', async () => {
    const h = harness({ session: managed, remotes: [remote({ chatEnabled: false })], turns: [turn], passes: 1 });

    await runLoop(h.deps);

    assert.ok(!h.events.includes('claim-chat'));
    assert.ok(h.events.includes('claim-job'));
  });

  it('«chat only» (jobs switched off for it): it never asks for a job, and still answers chat', async () => {
    const h = harness({ session: managed, remotes: [remote({ jobsEnabled: false })], jobs: [job], turns: [turn], passes: 1 });

    await runLoop(h.deps);

    assert.ok(!h.events.includes('claim-job'));
    assert.ok(!h.events.includes('process-job'));
    assert.ok(h.events.includes('claim-chat'));
    assert.ok(h.events.includes('process-chat'));
  });

  it('«chat only» holds when the next settings fetch fails (the last good settings decide)', async () => {
    const h = harness({ session: managed, remotes: [remote({ jobsEnabled: false }), new Error('fetch failed')], jobs: [job, job], passes: 2 });

    await runLoop(h.deps);

    assert.ok(!h.events.includes('claim-job'));
  });

  it('an older bridge that does not send jobsEnabled: jobs are taken as before', async () => {
    const h = harness({ session: managed, remotes: [remote()], jobs: [job], passes: 1 });

    await runLoop(h.deps);

    assert.ok(h.events.includes('process-job'));
  });

  it('says «chat only» once when it is switched on and once when jobs come back, not on every poll', async () => {
    const h = harness({
      session: managed,
      remotes: [remote({ jobsEnabled: false }), remote({ jobsEnabled: false }), remote({ jobsEnabled: false }), remote({ jobsEnabled: true })],
      passes: 4,
    });
    const said: string[] = [];
    h.deps.log = { info: (_o: object, message: string) => void said.push(message), warn: () => undefined, error: () => undefined } as never;

    await runLoop(h.deps);

    assert.equal(said.filter((m) => m.startsWith('chat only')).length, 1);
    assert.equal(said.filter((m) => m.startsWith('jobs are switched on again')).length, 1);
    assert.equal(h.events.filter((e) => e === 'claim-job').length, 1);
  });

  it('carries on with the last settings when bridge cannot be reached for a moment', async () => {
    const h = harness({
      session: managed,
      remotes: [remote({ pollIntervalSec: 7 }), new Error('fetch failed')],
      passes: 2,
    });

    await runLoop(h.deps);

    const sleeps = h.events.filter((event) => event.startsWith('sleep:'));

    assert.deepEqual(sleeps, ['sleep:7000', 'sleep:7000']);
  });

  it('a worker the owner paused stays paused when the next settings fetch fails, even though the claim would go through', async () => {
    const h = harness({
      session: managed,
      remotes: [remote({ enabled: false }), new Error('fetch failed')],
      jobs: [job, job],
      turns: [turn, turn],
      passes: 2,
    });

    await runLoop(h.deps);

    assert.ok(!h.events.includes('claim-job'), 'no job on either pass');
    assert.ok(!h.events.includes('claim-chat'), 'no chat turn either');
  });

  it('a worker with a VPN takes no job and no chat turn on a pass whose settings fetch failed (the tunnel cannot be re-checked)', async () => {
    const h = harness({
      session: managed,
      remotes: [remote({ vpnLinks: ['vless://a'] }), new Error('fetch failed')],
      jobs: [null, job],
      turns: [null, turn],
      passes: 2,
    });

    await runLoop(h.deps);

    assert.equal(h.events.filter((event) => event === 'claim-job').length, 1, 'only the pass whose fetch worked claims');
    assert.equal(h.events.filter((event) => event === 'claim-chat').length, 1);
    assert.equal(h.events[h.events.length - 1], 'sleep:3000');
  });

  it('a single vpnLink, cold standby links or a tunnel reported down count as a VPN too', async () => {
    for (const vpn of [{ vpnLink: 'vless://a' }, { vpnStandbyLinks: ['vless://b'] }, { vpnDown: true }]) {
      const h = harness({ session: managed, remotes: [remote(vpn), new Error('fetch failed')], jobs: [null, job], passes: 2 });

      await runLoop(h.deps);

      assert.equal(h.events.filter((event) => event === 'claim-job').length, vpn.vpnDown ? 0 : 1, JSON.stringify(vpn));
    }
  });

  it('after a failed fetch the VPN worker is back at work as soon as a fetch succeeds', async () => {
    const h = harness({
      session: managed,
      remotes: [remote({ vpnLinks: ['vless://a'] }), new Error('fetch failed'), remote({ vpnLinks: ['vless://a'] })],
      jobs: [null, null, job],
      passes: 3,
    });

    await runLoop(h.deps);

    assert.equal(h.events.filter((event) => event === 'claim-job').length, 2);
  });

  it('a plain worker (no VPN, not paused) still claims after a failed fetch, with the last settings', async () => {
    const h = harness({
      session: managed,
      remotes: [remote({ pollIntervalSec: 7, chatEnabled: false }), new Error('fetch failed')],
      jobs: [null, job],
      turns: [turn, turn],
      passes: 2,
    });

    await runLoop(h.deps);

    assert.equal(h.events.filter((event) => event === 'claim-job').length, 2);
    assert.ok(!h.events.includes('claim-chat'), 'the last settings switched chat off, and a failed fetch does not switch it back on');
  });

  it('a managed worker whose very first fetch fails claims nothing until a fetch succeeds', async () => {
    const h = harness({
      session: managed,
      remotes: [new Error('fetch failed'), new Error('fetch failed'), remote()],
      jobs: [job, job, job],
      turns: [turn, turn, turn],
      passes: 3,
    });

    await runLoop(h.deps);

    const firstClaim = h.events.indexOf('claim-job');
    const fetches = h.events.slice(0, firstClaim).filter((event) => event === 'fetch-config').length;

    assert.equal(fetches, 3, 'the first claim comes only after the third fetch, the one that worked');
    assert.equal(h.events.filter((event) => event === 'claim-job').length, 1);
  });

  it('a legacy worker has no settings to fetch and is never held back', async () => {
    const h = harness({ session: legacy, jobs: [job], passes: 1 });

    await runLoop(h.deps);

    assert.ok(h.events.includes('claim-job'));
  });

  it('a worker bridge no longer knows forgets its key and waits to be enrolled again', async () => {
    const h = harness({
      session: managed,
      remotes: [new WorkerRevokedError()],
      sessionAfterRevoke: null,
      passes: 5,
    });

    await runLoop(h.deps);

    assert.deepEqual(h.events, ['clients:brw_k', 'fetch-config', 'forget-key', 'wait-for-enrolment']);
    assert.ok(!h.events.includes('claim-job'), 'nothing is claimed with a revoked key');
  });

  it('…and goes on working under the new identity once it is enrolled again', async () => {
    const reborn: Session = { mode: 'managed', key: 'brw_new', name: 'green-2' };
    const h = harness({
      session: managed,
      remotes: [new WorkerRevokedError(), remote({ name: 'green-2' })],
      sessionAfterRevoke: reborn,
      passes: 1,
    });

    await runLoop(h.deps);

    assert.ok(h.events.includes('clients:brw_new'));
    assert.equal(h.claimNames[0], 'green-2');
  });

  it('a failing job poll is logged and the loop carries on', async () => {
    const h = harness({ session: legacy, jobs: [new Error('boom')], passes: 1 });

    await runLoop(h.deps);

    assert.ok(h.events.includes('claim-chat'));
  });
});

describe('runLoop when processing throws', () => {
  it('logs a rejected processJob and claims the next job', async () => {
    const h = harness({ session: legacy, jobs: [job, job], passes: 1 });
    const errors: unknown[][] = [];
    h.deps.log = { ...h.deps.log, error: (...args: unknown[]) => void errors.push(args) } as LoopDeps['log'];
    let calls = 0;
    const original = h.deps.processJob;
    h.deps.processJob = async (client, j, config) => {
      calls += 1;
      if (calls === 1) throw new Error('EACCES');
      await original(client, j, config);
    };

    await runLoop(h.deps);

    assert.equal(calls, 2);
    assert.equal(errors.length, 1);
    assert.equal(h.events.filter((e) => e === 'claim-job').length, 2);
  });

  it('logs a rejected chat turn and keeps polling', async () => {
    const h = harness({ session: legacy, turns: [turn], passes: 1 });
    const errors: unknown[][] = [];
    h.deps.log = { ...h.deps.log, error: (...args: unknown[]) => void errors.push(args) } as LoopDeps['log'];
    h.deps.processChatTurn = async () => {
      throw new Error('boom');
    };

    await runLoop(h.deps);

    assert.equal(errors.length, 1);
  });
});

describe('runLoop: a VPN that is down', () => {
  it('takes no job and no chat turn while the tunnel is down, and sleeps one poll interval instead', async () => {
    const h = harness({ session: managed, passes: 2, remotes: [remote({ vpnDown: true }), remote({ vpnDown: true })], jobs: [job, job], turns: [turn, turn] });

    await runLoop(h.deps);

    assert.deepEqual(h.events.filter((event) => event.startsWith('claim') || event.startsWith('job') || event.startsWith('chat')), []);
    assert.equal(h.events.filter((event) => event === 'sleep:3000').length, 2);
  });

  it('takes jobs again as soon as the tunnel is back', async () => {
    const h = harness({ session: managed, passes: 2, remotes: [remote({ vpnDown: true }), remote({ vpnDown: false })], jobs: [job] });

    await runLoop(h.deps);

    assert.ok(h.events.includes('claim-job'));
    assert.deepEqual(h.events.filter((event) => event === 'claim-job').length, 1);
  });

  it('says it once when the tunnel goes down and once when it is back, not on every poll', async () => {
    const warns: string[] = [];
    const infos: string[] = [];
    const h = harness({ session: managed, passes: 4, remotes: [remote({ vpnDown: true }), remote({ vpnDown: true }), remote({ vpnDown: true }), remote({ vpnDown: false })] });

    await runLoop({ ...h.deps, log: { info: (_o, m) => infos.push(m), warn: (_o, m) => warns.push(m), error: () => undefined } });

    assert.equal(warns.filter((m) => m.includes('VPN tunnel is down')).length, 1);
    assert.equal(infos.filter((m) => m.includes('VPN tunnel is back')).length, 1);
  });

  it('does not hold back a worker whose settings say nothing about a VPN', async () => {
    const h = harness({ session: managed, passes: 1, remotes: [remote()], jobs: [job] });

    await runLoop(h.deps);

    assert.ok(h.events.includes('claim-job'));
  });
});

