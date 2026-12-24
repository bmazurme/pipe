import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';

import {
  buildAllowedEnv,
  isKillError,
  killProcessTree,
  spawnWithDeadline,
  SpawnDeadlineError,
  type DeadlineHandle,
  type SpawnFn,
} from './claudeCli.js';

const node = process.execPath;
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);

    // A killed process nobody reaped (no init reaper in a container) is a zombie: dead, but still signalable.
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);

      return state !== 'Z';
    } catch {
      return true;
    }
  } catch {
    return false;
  }
};
const waitGone = async (pid: number, ms = 3000): Promise<boolean> => {
  const until = Date.now() + ms;

  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  return !alive(pid);
};

describe('buildAllowedEnv', () => {
  const allow = /^(PATH|HOME|NODE_.*)$/;
  const deny = /^(SECRET_|BRIDGE_)|_FILE$/;

  it('passes the allowed names only and drops undefined values', () => {
    const env = buildAllowedEnv({ PATH: '/bin', HOME: '/h', NODE_ENV: 'x', OTHER: 'y', GONE: undefined }, { allow, deny });

    assert.deepEqual(env, { PATH: '/bin', HOME: '/h', NODE_ENV: 'x' });
  });

  it('the deny list wins over allow and over extra', () => {
    const env = buildAllowedEnv(
      { PATH: '/bin', NODE_KEY_FILE: '/k', BRIDGE_API_KEY: 'k', MY_VAR: '1', SECRET_X: 's' },
      { allow, deny, extra: ['MY_VAR', 'SECRET_X', 'BRIDGE_API_KEY'] },
    );

    assert.deepEqual(env, { PATH: '/bin', MY_VAR: '1' });
  });

  it('extra lets a name through that allow does not match', () => {
    assert.deepEqual(buildAllowedEnv({ MY_VAR: '1', OTHER: '2' }, { allow, extra: new Set(['MY_VAR']) }), { MY_VAR: '1' });
  });

  it('without a deny rule nothing is denied', () => {
    assert.deepEqual(buildAllowedEnv({ HOME: '/h' }, { allow }), { HOME: '/h' });
  });
});

describe('isKillError', () => {
  it('is true only for a refused signal', () => {
    assert.equal(isKillError(Object.assign(new Error('kill EPERM'), { code: 'EPERM', syscall: 'kill' })), true);
    assert.equal(isKillError(Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT', syscall: 'spawn x' })), false);
    assert.equal(isKillError(undefined), false);
  });
});

describe('killProcessTree', () => {
  it('falls back to the child when the group cannot be signalled, and never throws', () => {
    const signals: string[] = [];

    // pid 0x7ffffff0 has no such group
    killProcessTree({ pid: 0x7ffffff0, kill: (s) => (signals.push(String(s)), true) }, 'SIGTERM');
    assert.deepEqual(signals, ['SIGTERM']);
    assert.doesNotThrow(() =>
      killProcessTree(
        {
          pid: undefined,
          kill: () => {
            throw new Error('gone');
          },
        },
        'SIGKILL',
      ),
    );
  });
});

describe('spawnWithDeadline', () => {
  it('returns stdout, stderr and the exit code, whatever the code is', async () => {
    const result = await spawnWithDeadline(node, ['-e', 'process.stdout.write("out");process.stderr.write("err");process.exit(3)']);

    assert.deepEqual(result, { stdout: 'out', stderr: 'err', code: 3 });
  });

  it('writes stdin to the child and closes it', async () => {
    const result = await spawnWithDeadline(node, ['-e', 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>process.stdout.write(d.toUpperCase()))'], { stdin: 'hello' });

    assert.equal(result.stdout, 'HELLO');
  });

  it('a child that exits without reading its stdin (EPIPE) is no failure: its exit code is the answer', async () => {
    const result = await spawnWithDeadline(node, ['-e', 'process.exit(4)'], { stdin: 'x'.repeat(8 * 1024 * 1024) });

    assert.equal(result.code, 4);
  });

  it('closes stdin when none is given (a child that reads it does not hang)', async () => {
    const result = await spawnWithDeadline(node, ['-e', 'process.stdin.on("data",()=>{}).on("end",()=>process.stdout.write("eof"))'], { timeoutMs: 5000 });

    assert.equal(result.stdout, 'eof');
  });

  it('hands the given env to the child, and only that', async () => {
    const result = await spawnWithDeadline(node, ['-e', 'process.stdout.write(JSON.stringify([process.env.A,process.env.HOME??null]))'], { env: { A: '1', PATH: process.env.PATH } });

    assert.equal(result.stdout, '["1",null]');
  });

  it('keeps only the tail of the output and streams all of it', async () => {
    const live: string[] = [];
    const result = await spawnWithDeadline(node, ['-e', 'process.stdout.write("a".repeat(50)+"TAIL")'], { maxOutputChars: 10, onStdout: (text) => live.push(text) });

    assert.equal(result.stdout, 'aaaaaaTAIL');
    assert.equal(live.join(''), `${'a'.repeat(50)}TAIL`);
  });

  it('maxOutputChars 0 keeps nothing, the callbacks still see everything', async () => {
    const err: string[] = [];
    const result = await spawnWithDeadline(node, ['-e', 'process.stdout.write("x");process.stderr.write("y")'], { maxOutputChars: 0, onStderr: (t) => err.push(t) });

    assert.deepEqual(result, { stdout: '', stderr: '', code: 0 });
    assert.deepEqual(err, ['y']);
  });

  it('does not garble a character split across two chunks', async () => {
    const chunks: string[] = [];
    const result = await spawnWithDeadline(
      node,
      ['-e', 'const b=Buffer.from("€");process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),60)'],
      { onStdout: (t) => chunks.push(t) },
    );

    assert.equal(result.stdout, '€');
    assert.equal(chunks.join(''), '€');
  });

  it('rejects with the spawn error when the program does not exist', async () => {
    await assert.rejects(spawnWithDeadline('definitely-not-a-program-pipe', []), (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
  });

  it('a past deadline kills the child AND what it started (the whole process group), then rejects', async () => {

    // The child forks a grandchild that outlives it by ignoring SIGTERM, prints both pids, and itself hangs.
    const script = `
      const { spawn } = require('node:child_process');
      const grand = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], { stdio: 'ignore' });
      process.stdout.write(JSON.stringify({ child: process.pid, grand: grand.pid }) + '\\n');
      setInterval(() => {}, 1000);
    `;
    let pids: { child: number; grand: number } | undefined;
    const started = Date.now();

    await assert.rejects(
      spawnWithDeadline(node, ['-e', script], {
        timeoutMs: 600,
        killGraceMs: 300,
        label: 'agent',
        onStdout: (text) => {
          pids ??= JSON.parse(text.split('\n')[0]);
        },
      }),
      (error: unknown) => {
        assert.ok(error instanceof SpawnDeadlineError);
        assert.equal(error.kind, 'timeout');
        assert.match(error.message, /^agent timed out after 1s and was killed$/);
        assert.match(error.stdout, /"child"/);

        return true;
      },
    );

    assert.ok(pids, 'the pids were printed');
    assert.ok(Date.now() - started < 8000);
    assert.equal(await waitGone(pids.child), true, 'the child is gone');
    assert.equal(await waitGone(pids.grand), true, 'the grandchild is gone too');
  });

  it('an abort signal runs the same ladder and rejects as «aborted»', async () => {

    const controller = new AbortController();
    const run = spawnWithDeadline(node, ['-e', 'setInterval(()=>{},1000)'], { killGraceMs: 200, signal: controller.signal });

    setTimeout(() => controller.abort(), 150);

    await assert.rejects(run, (error: unknown) => error instanceof SpawnDeadlineError && error.kind === 'aborted' && /was stopped/.test(error.message));
  });

  it('an already aborted signal rejects without starting anything', async () => {
    const controller = new AbortController();
    let spawned = false;

    controller.abort();
    await assert.rejects(
      spawnWithDeadline('x', [], {
        signal: controller.signal,
        spawn: (() => {
          spawned = true;
        }) as unknown as SpawnFn,
      }),
      (error: unknown) => error instanceof SpawnDeadlineError && error.kind === 'aborted',
    );
    assert.equal(spawned, false);
  });

  it('extendTo moves the deadline later, never earlier, and not after it fired', async () => {
    const deadline: DeadlineHandle = { extendTo: () => assert.fail('replaced by spawnWithDeadline') };
    const started = Date.now();
    const run = spawnWithDeadline(node, ['-e', 'setTimeout(()=>process.stdout.write("done"),700)'], { timeoutMs: 300, deadline });

    deadline.extendTo(100); // earlier: ignored
    deadline.extendTo(3000);

    const result = await run;

    assert.equal(result.stdout, 'done');
    assert.ok(Date.now() - started >= 650);
  });

  it('extendTo is ignored for a run without a limit', async () => {
    const deadline: DeadlineHandle = { extendTo: () => {} };
    const run = spawnWithDeadline(node, ['-e', 'process.stdout.write("ok")'], { deadline });

    deadline.extendTo(10);
    assert.equal((await run).stdout, 'ok');
  });

  it('signals through the caller\'s killTree, and a refused signal (kill EPERM) does not fail the run', async () => {
    const signals: string[] = [];
    let closed = false;
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; pid?: number };

    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();

    const run = spawnWithDeadline('x', [], {
      timeoutMs: 20,
      killGraceMs: 20,
      spawn: (() => child) as unknown as SpawnFn,
      killTree: (_child, signal) => {
        signals.push(signal);
        // what node does when it may not signal the child: an `error` event
        setImmediate(() => child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM', syscall: 'kill' })));
        if (signal === 'SIGKILL' && !closed) {
          closed = true;
          setImmediate(() => child.emit('close', null));
        }
      },
    });

    await assert.rejects(run, (error: unknown) => error instanceof SpawnDeadlineError && error.kind === 'timeout');
    // TERM, then KILL after the grace, then KILL once more when the child is gone
    assert.deepEqual(signals.slice(0, 2), ['SIGTERM', 'SIGKILL']);
  });
});

describe('spawnWithDeadline idleTimeoutMs', () => {
  const nodeBin = process.execPath;

  it('kills a child that printed once and went silent, with kind idle', async () => {
    const started = Date.now();
    const run = spawnWithDeadline(nodeBin, ['-e', 'process.stdout.write("hi");setInterval(()=>{},1000)'], { idleTimeoutMs: 300, killGraceMs: 200, label: 'claude' });

    await assert.rejects(run, (error: unknown) => {
      return error instanceof SpawnDeadlineError && error.kind === 'idle' && /claude printed nothing for 0s and was killed \(stalled\)/.test(error.message) && error.stdout === 'hi';
    });
    assert.ok(Date.now() - started < 3000);
  });

  it('does not kill a child that keeps printing past idleTimeoutMs', async () => {
    const script = 'let n=0;const t=setInterval(()=>{process.stdout.write("x");if(++n>=8){clearInterval(t)}},100)';
    const result = await spawnWithDeadline(nodeBin, ['-e', script], { idleTimeoutMs: 400, killGraceMs: 200 });

    assert.equal(result.stdout, 'xxxxxxxx');
    assert.equal(result.code, 0);
  });

  it('timeoutMs still wins when it comes first', async () => {
    const run = spawnWithDeadline(nodeBin, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 200, idleTimeoutMs: 5000, killGraceMs: 200 });

    await assert.rejects(run, (error: unknown) => error instanceof SpawnDeadlineError && error.kind === 'timeout');
  });
});
