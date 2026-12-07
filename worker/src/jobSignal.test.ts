import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';

import { isKillError, signalGroupCommand, signalJobTree, type SignalSpawn } from './jobSignal.js';

const setpriv = { WORKER_RUN_AS_VIA: 'setpriv', WORKER_RUN_AS_GROUP: 'pipe-jobs' } as NodeJS.ProcessEnv;
const sudo = { WORKER_RUN_AS_VIA: 'sudo' } as NodeJS.ProcessEnv;

describe('signalGroupCommand', () => {
  it('in the container image (setpriv) the signal is sent by a process of the runner user, with no capabilities and no new privileges', () => {
    const command = signalGroupCommand('pipe-runner', 4242, 'SIGTERM', setpriv);

    assert.equal(command?.command, 'setpriv');
    assert.deepEqual(command?.args.slice(0, 6), ['--reuid=pipe-runner', '--regid=pipe-jobs', '--init-groups', '--inh-caps=-all', '--ambient-caps=-all', '--no-new-privs']);
    assert.deepEqual(command?.args.slice(6), ['sh', '-c', 'kill -s "$1" -- "-$2"', 'sh', 'TERM', '4242']);
  });

  it('under sudo no helper is needed: sudo keeps the worker\'s real uid, so the worker may signal it itself', () => {
    assert.equal(signalGroupCommand('pipe-runner', 4242, 'SIGTERM', sudo), null);
  });

  it('refuses a group that could hit more than the job (pid 0/1, negative, fractional) and a signal name that is not one', () => {
    for (const pid of [0, 1, -5, 1.5, Number.NaN]) assert.throws(() => signalGroupCommand('pipe-runner', pid, 'SIGTERM', setpriv), /refusing/);
    assert.throws(() => signalGroupCommand('pipe-runner', 4242, 'SIGTERM; rm -rf /' as NodeJS.Signals, setpriv), /refusing/);
    assert.throws(() => signalGroupCommand('pipe-runner', 4242, 'TERM' as NodeJS.Signals, setpriv), /refusing/);
  });
});

describe('signalJobTree', () => {
  const fakeChild = (pid: number | undefined = 999_999) => {
    const killed: string[] = [];

    return { child: { pid, kill: (signal: NodeJS.Signals) => (killed.push(signal), true) }, killed };
  };

  it('with the helper (container image) asks it to signal the group and does not touch the child itself', () => {
    const { child, killed } = fakeChild();
    const calls: Array<[string, string[]]> = [];
    const run = ((command: string, args: string[]) => (calls.push([command, args]), { status: 0 })) as unknown as SignalSpawn;
    const before = process.env.WORKER_RUN_AS_VIA;

    process.env.WORKER_RUN_AS_VIA = 'setpriv';

    try {
      signalJobTree(child, 'SIGKILL', 'pipe-runner', run);
    } finally {
      if (before === undefined) delete process.env.WORKER_RUN_AS_VIA;
      else process.env.WORKER_RUN_AS_VIA = before;
    }

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'setpriv');
    assert.deepEqual(calls[0][1].slice(-2), ['KILL', '999999']);
    assert.deepEqual(killed, []);
  });

  it('a helper that fails (or cannot start) is not the end: the direct attempts follow, and nothing throws', () => {
    const before = process.env.WORKER_RUN_AS_VIA;

    process.env.WORKER_RUN_AS_VIA = 'setpriv';

    try {
      for (const result of [{ status: 1 }, { status: null, error: new Error('ENOENT') }]) {
        const { child, killed } = fakeChild();

        signalJobTree(child, 'SIGTERM', 'pipe-runner', (() => result) as unknown as SignalSpawn);
        assert.deepEqual(killed, ['SIGTERM'], 'falls back to the child (there is no such group)');
      }
    } finally {
      if (before === undefined) delete process.env.WORKER_RUN_AS_VIA;
      else process.env.WORKER_RUN_AS_VIA = before;
    }
  });

  it('a child that refuses to be killed does not make the call throw', () => {
    const child = {
      pid: undefined,
      kill: () => {
        throw new Error('kill EPERM');
      },
    };

    assert.doesNotThrow(() => signalJobTree(child, 'SIGTERM'));
  });

  it('without a runner user it kills the whole process group: a grandchild dies with the child', { skip: process.platform === 'win32' }, async () => {
    const child = spawn(process.execPath, ['-e', `
      const { spawn } = require('node:child_process');
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      console.log(grandchild.pid);
      setInterval(() => {}, 1000);
    `], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    const grandchildPid = await new Promise<number>((resolve) => child.stdout.once('data', (chunk) => resolve(Number(String(chunk).trim()))));
    const closed = new Promise((resolve) => child.once('close', resolve));

    signalJobTree(child, 'SIGKILL');
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.throws(() => process.kill(grandchildPid, 0), /ESRCH/, 'the grandchild is gone too');
  });
});

describe('isKillError', () => {
  it('is true for the error event a refused child.kill produces, false for a spawn failure', () => {
    assert.equal(isKillError(Object.assign(new Error('kill EPERM'), { code: 'EPERM', syscall: 'kill' })), true);
    assert.equal(isKillError(Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT', syscall: 'spawn claude' })), false);
    assert.equal(isKillError(new Error('x')), false);
    assert.equal(isKillError(undefined), false);
  });
});
