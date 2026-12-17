import { spawn, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

import AdmZip from 'adm-zip';
import type { RollbackInfoType, UpdateForceResultType, UpdateProgressType } from '@reports/shared';

import { isSafeReleasePath, rollbackAvailability } from '../../../../scripts/apply-update.mjs';
import { describeFetchError } from '../utils/describe-fetch-error';
import { getSettings } from '../settings/props';
import { updateChecker } from './check';
import { verifyReleaseSignature } from './release-signature';
import { REPORTS_ROOT } from './release';
import { TRUSTED_RELEASE_KEYS } from './trusted-keys';

export const DOWNLOAD_TIMEOUT_MS = 180_000;
const STATE_DIR = '.update';
const MAX_ENTRIES = 20_000;
const MAX_UNPACKED_BYTES = 300 * 1024 * 1024;
// A running update that has not said a word for this long is taken to be dead (its machine slept, its process was killed).
const STALE_AFTER_MS = 20 * 60 * 1000;
// Some phases have a deadline of their own, far shorter: a download ends (done or failed) within DOWNLOAD_TIMEOUT_MS, and the applier says «applying»
// within seconds of «staged». Waiting 20 minutes for those two is what made the banner sit on «Скачиваю новую версию…».
const STALE_AFTER_BY_PHASE_MS: Partial<Record<UpdateProgressType['phase'], number>> = {
  downloading: DOWNLOAD_TIMEOUT_MS + 60_000,
  staged: 3 * 60 * 1000,
};
const RELEASE_FILE = 'reports/release.json';

// reports/ and packages/protocol/ sit side by side in the zip, so this folder is the parent of reports/.
export const INSTALL_ROOT = dirname(REPORTS_ROOT.replace(/[\\/]+$/, ''));

const ACTIVE_PHASES = ['downloading', 'staged', 'applying', 'installing', 'building', 'rolling-back'];

function readRawProgress(installRoot: string): UpdateProgressType | null {
  try {
    return JSON.parse(readFileSync(join(installRoot, STATE_DIR, 'status.json'), 'utf-8')) as UpdateProgressType;
  } catch {
    return null;
  }
}

export function readProgress(installRoot: string = INSTALL_ROOT, now: number = Date.now(), currentPid: number = process.pid): UpdateProgressType | null {
  const progress = readRawProgress(installRoot);

  if (!progress) return null;

  // The download runs inside the server: when the status was written by another server process, that one is gone and so is its download.
  if (progress.phase === 'downloading' && progress.serverPid !== undefined && progress.serverPid !== currentPid) {
    return { ...progress, phase: 'failed', message: 'Скачивание прервано: сервер reports был перезапущен. Нажмите «Обновить» ещё раз.' };
  }

  const limit = STALE_AFTER_BY_PHASE_MS[progress.phase] ?? STALE_AFTER_MS;

  if (ACTIVE_PHASES.includes(progress.phase) && now - new Date(progress.updatedAt).getTime() > limit) {
    return { ...progress, phase: 'failed', message: 'Обновление не отвечает уже давно — считаю его прерванным. Попробуйте ещё раз.' };
  }

  return progress;
}

// What the files of a release hash to — the same function bridge computes it with: every path and the bytes of every file,
// in path order, release.json left out. A download that does not hash to the id it announces is not used.
export function computeReleaseId(entries: Map<string, Buffer>): string {
  const hash = createHash('sha256');

  for (const path of [...entries.keys()].filter((name) => name !== RELEASE_FILE).sort()) {
    const content = entries.get(path)!;

    hash.update(path).update('\0').update(String(content.byteLength)).update('\0').update(content);
  }

  return hash.digest('hex');
}

// The zip as a map of path → bytes, with every path checked and the size bounded (a zip can lie about what it unpacks to).
export function unpackRelease(
  zipBytes: Buffer,
  { maxEntries = MAX_ENTRIES, maxUnpackedBytes = MAX_UNPACKED_BYTES }: { maxEntries?: number; maxUnpackedBytes?: number } = {},
): Map<string, Buffer> {
  const zip = new AdmZip(zipBytes);
  const entries = new Map<string, Buffer>();
  let total = 0;

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    if (entries.size >= maxEntries) throw new Error('В архиве слишком много файлов — не обновляю');
    if (!isSafeReleasePath(entry.entryName)) throw new Error(`В архиве недопустимый путь: ${entry.entryName} — не обновляю`);

    // The declared size is checked before inflating; the check after it stays as a backstop, since a header can lie.
    if (total + entry.header.size > MAX_UNPACKED_BYTES) throw new Error('Распакованный архив слишком велик — не обновляю');

    const data = entry.getData();

    total += data.byteLength;
    if (total > maxUnpackedBytes) throw new Error('Распакованный архив слишком велик — не обновляю');
    entries.set(entry.entryName, data);
  }

  return entries;
}

export interface ReleaseDownload {
  bytes: Buffer;
  releaseId: string | null;
  sha256: string | null;
  // `keyId:base64` entries bridge signed the release with (X-Release-Signatures); empty from a bridge that does not sign.
  signatures?: string[];
}

export async function downloadRelease(cancel?: AbortSignal): Promise<ReleaseDownload> {
  const { bridgeApiUrl, bridgeApiKey: apiKey } = getSettings();

  if (!bridgeApiUrl || !apiKey) throw new Error('Обновление: укажите адрес bridge и API-ключ на странице Settings');

  const url = new URL('/api/v1/reports-release/download', new URL(bridgeApiUrl).origin);
  // The deadline covers the body too (a download that stalls half-way ends at it); `cancel` is the owner's «stop».
  const signal = cancel ? AbortSignal.any([AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), cancel]) : AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const response = await fetch(url, { headers: { 'X-Api-Key': apiKey }, signal }).catch((error) => {
    throw cancel?.aborted ? new Error('Скачивание остановлено вручную') : describeFetchError(error, url);
  });

  if (!response.ok) throw new Error(`Bridge вернул ошибку ${response.status} при скачивании обновления`);

  return {
    bytes: Buffer.from(await response.arrayBuffer().catch((error) => {
      throw cancel?.aborted ? new Error('Скачивание остановлено вручную') : describeFetchError(error, url);
    })),
    releaseId: response.headers.get('x-release-id'),
    sha256: response.headers.get('x-release-sha256'),
    signatures: (response.headers.get('x-release-signatures') ?? '').split(',').map((entry) => entry.trim()).filter(Boolean),
  };
}

// An update replaces files in place, which is only safe in an install that came from the zip: a git work tree is the
// developer's own (`git pull` is how that one is updated), a folder without protocol beside it is not the zip layout, and
// a Docker image is rebuilt rather than patched (REPORTS_SELF_UPDATE=off, set by its Dockerfile).
export function assertSelfUpdatable(installRoot: string = INSTALL_ROOT, env: NodeJS.ProcessEnv = process.env): void {
  if (env.REPORTS_SELF_UPDATE === 'off') {
    throw new Error('Самообновление отключено в этом запуске (Docker-образ обновляется пересборкой: docker compose up -d --build)');
  }
  if (existsSync(join(installRoot, '.git')) || existsSync(join(REPORTS_ROOT, '.git'))) {
    throw new Error('Это git-репозиторий — reports обновляется через git pull, а не самообновлением (чтобы не затереть вашу работу)');
  }
  if (!existsSync(join(installRoot, 'packages', 'protocol', 'package.json'))) {
    throw new Error('reports установлен не из архива bridge (рядом с reports/ нет packages/protocol/) — самообновление недоступно');
  }
}

export interface StartUpdateDeps {
  installRoot: string;
  download: (cancel?: AbortSignal) => Promise<ReleaseDownload>;
  latestReleaseId: () => Promise<string | null>;
  launch: (script: string, args: string[], logPath: string) => void;
  // The download in this process, so «stop» can end it.
  downloads: { current: AbortController | null };
  mode: 'launcher' | 'other';
  pid: number;
  now: () => number;
  // Public keys a release may be signed with; none = no signature is required (trusted-keys.ts).
  trustedKeys: readonly string[];
}

// The download of this server process (there is at most one: startUpdate refuses to start a second).
const activeDownloads: { current: AbortController | null } = { current: null };

const defaultDeps = (): StartUpdateDeps => ({
  installRoot: INSTALL_ROOT,
  download: downloadRelease,
  latestReleaseId: async () => {
    const status = await updateChecker.status({ refresh: true });

    return status.updateAvailable ? (status.latest?.releaseId ?? null) : null;
  },
  launch: (script, args, logPath) => {
    mkdirSync(dirname(logPath), { recursive: true });
    const log = openSync(logPath, 'a');

    // Detached, on its own: this server may be restarted by its own file watcher the moment the first file is replaced.
    spawn(process.execPath, [script, ...args], { detached: true, stdio: ['ignore', log, log], windowsHide: true }).unref();
    closeSync(log);
  },
  downloads: activeDownloads,
  mode: process.env.REPORTS_LAUNCHER === '1' ? 'launcher' : 'other',
  pid: process.pid,
  now: Date.now,
  trustedKeys: TRUSTED_RELEASE_KEYS,
});

// Downloads the newest release, checks it, unpacks it next to the install (outside src/, so no watcher notices) and hands
// it to apply-update.mjs, which runs on its own. Returns as soon as the download has started (status `downloading`); the rest
// runs in the background, its progress and any failure are in the status file. `done` settles when that chain ends and never
// rejects, so a caller may ignore it.
export async function startUpdate(overrides: Partial<StartUpdateDeps> = {}): Promise<{ releaseId: string; done: Promise<void> }> {
  const deps = { ...defaultDeps(), ...overrides };

  assertSelfUpdatable(deps.installRoot);

  const running = readProgress(deps.installRoot, deps.now(), deps.pid);

  if (running && ACTIVE_PHASES.includes(running.phase)) throw new Error('Обновление уже идёт — дождитесь его окончания');

  const releaseId = await deps.latestReleaseId();

  if (!releaseId) throw new Error('Новой версии нет — обновлять нечего');

  const stateDir = join(deps.installRoot, STATE_DIR);
  const statusPath = join(stateDir, 'status.json');
  const setStatus = (phase: UpdateProgressType['phase'], message: string) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(statusPath, JSON.stringify({ phase, message, releaseId, startedAt: new Date(deps.now()).toISOString(), updatedAt: new Date(deps.now()).toISOString(), serverPid: deps.pid }));
  };

  setStatus('downloading', 'Скачиваю новую версию…');

  const controller = new AbortController();

  deps.downloads.current = controller;

  const run = async () => {
    let download: ReleaseDownload;

    try {
      download = await deps.download(controller.signal);
    } finally {
      if (deps.downloads.current === controller) deps.downloads.current = null;
    }

    // Stopped by the owner while the last bytes were arriving: nothing of this download is used.
    if (controller.signal.aborted) throw new Error('Скачивание остановлено вручную');

    if (download.releaseId && download.releaseId !== releaseId) throw new Error('Bridge отдал другую сборку, чем объявил, — не обновляю');
    if (download.sha256 && createHash('sha256').update(download.bytes).digest('hex') !== download.sha256) {
      throw new Error('Контрольная сумма скачанного архива не совпала — файл повреждён по дороге, не обновляю');
    }

    const entries = unpackRelease(download.bytes);

    if (!entries.has(RELEASE_FILE)) throw new Error('В архиве нет reports/release.json — не обновляю');
    if (computeReleaseId(entries) !== releaseId) throw new Error('Содержимое архива не соответствует идентификатору релиза — не обновляю');

    // Who made this release: checked against the keys of the version that is RUNNING now, never against keys the download itself brings.
    const verdict = verifyReleaseSignature({ releaseId, manifestBytes: entries.get(RELEASE_FILE)!, signatures: download.signatures ?? [], trustedKeys: deps.trustedKeys });

    if (!verdict.ok) throw new Error(verdict.reason);
    if (!verdict.signed) console.warn('Update: no trusted release keys are configured — the release was installed without a signature check (reports/packages/server/src/updates/trusted-keys.ts)');

    const stagingDir = join(stateDir, 'staging');

    rmSync(stagingDir, { recursive: true, force: true });
    for (const [path, data] of entries) {
      const destination = join(stagingDir, 'files', path);

      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, data);
    }

    // The new release's own applier when it has one; otherwise the one already installed.
    const staged = join(stagingDir, 'files', 'reports', 'scripts', 'apply-update.mjs');
    const script = existsSync(staged) ? staged : join(REPORTS_ROOT, 'scripts', 'apply-update.mjs');
    const args = ['--root', deps.installRoot, '--staging', stagingDir, ...(deps.mode === 'launcher' ? ['--restart', 'launcher', '--pid', String(deps.pid)] : [])];

    setStatus('staged', 'Новая версия скачана и проверена — применяю…');
    deps.launch(script, args, join(stateDir, 'update.log'));
  };

  const done = run().catch((error: unknown) => {
    console.error('Update error:', error);
    // A stopped update was already given its final status by forceStopUpdate: this late failure must not overwrite what comes after it.
    if (controller.signal.aborted) return;

    try {
      setStatus('failed', error instanceof Error ? error.message : String(error));
      rmSync(join(stateDir, 'staging'), { recursive: true, force: true });
    } catch (writeError) {
      console.error('Could not record the failed update:', writeError);
    }
  });

  return { releaseId, done };
}

// ---- back to the previous version ------------------------------------------------------------------------------------------------------

// What the status endpoint says about going back: null when no update has been made here (nothing to go back to), otherwise whether it is possible now.
export function readRollbackInfo(installRoot: string = INSTALL_ROOT): RollbackInfoType | null {
  const { available, reason, last } = rollbackAvailability(installRoot);

  if (!last) return null;

  return { available, reason, toVersion: last.fromVersion, toReleaseId: last.from, updatedAt: last.at };
}

export interface RollbackDeps {
  installRoot: string;
  launch: (script: string, args: string[], logPath: string) => void;
  mode: 'launcher' | 'other';
  pid: number;
  now: () => number;
}

// Starts the applier in its «back to the previous version» mode and answers at once; progress and the outcome are in the status file, like an update's.
// The installed copy of the script is used (a rollback has nothing staged), and it needs no network.
export function startRollback(overrides: Partial<RollbackDeps> = {}): { toVersion: string | null } {
  const deps: RollbackDeps = {
    installRoot: INSTALL_ROOT,
    launch: defaultDeps().launch,
    mode: process.env.REPORTS_LAUNCHER === '1' ? 'launcher' : 'other',
    pid: process.pid,
    now: Date.now,
    ...overrides,
  };

  assertSelfUpdatable(deps.installRoot);

  const running = readProgress(deps.installRoot, deps.now(), deps.pid);

  if (running && ACTIVE_PHASES.includes(running.phase)) throw new Error('Обновление уже идёт — дождитесь его окончания');

  const info = readRollbackInfo(deps.installRoot);

  if (!info?.available) throw new Error(info?.reason ?? 'Предыдущего обновления нет — откатываться некуда.');

  const stateDir = join(deps.installRoot, STATE_DIR);
  const at = new Date(deps.now()).toISOString();

  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    join(stateDir, 'status.json'),
    JSON.stringify({ phase: 'rolling-back', message: 'Возвращаю прошлую версию…', releaseId: info.toReleaseId, startedAt: at, updatedAt: at, serverPid: deps.pid, action: 'rollback' }),
  );
  deps.launch(
    join(REPORTS_ROOT, 'scripts', 'apply-update.mjs'),
    ['--root', deps.installRoot, '--rollback-previous', '1', ...(deps.mode === 'launcher' ? ['--restart', 'launcher', '--pid', String(deps.pid)] : [])],
    join(stateDir, 'update.log'),
  );

  return { toVersion: info.toVersion };
}

// ---- «stop and start again» -----------------------------------------------------------------------------------------------------------

export interface ForceStopDeps {
  installRoot: string;
  downloads: { current: AbortController | null };
  now: () => number;
  // Is this pid a Node process (what the applier is)? A pid read from a file is never killed on trust: it may be long gone and reused.
  isNodeProcess: (pid: number) => boolean;
  killTree: (pid: number) => void;
  isAlive: (pid: number) => boolean;
  wait: (ms: number) => Promise<void>;
  launch: (script: string, args: string[], logPath: string) => void;
}

function isNodeProcessDefault(pid: number): boolean {
  const result = process.platform === 'win32'
    ? spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf-8', windowsHide: true })
    : spawnSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf-8' });

  return result.status === 0 && /node/i.test(result.stdout ?? '');
}

function killTreeDefault(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });

    return;
  }

  try {
    // The applier is detached = leader of its own group: its npm/tsc children go with it.
    process.kill(-pid, 'SIGKILL');
  } catch {
    process.kill(pid, 'SIGKILL');
  }
}

function isAliveDefault(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

const defaultForceDeps = (): ForceStopDeps => ({
  installRoot: INSTALL_ROOT,
  downloads: activeDownloads,
  now: Date.now,
  isNodeProcess: isNodeProcessDefault,
  killTree: killTreeDefault,
  isAlive: isAliveDefault,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  launch: defaultDeps().launch,
});

// Stops whatever update is going on, whatever state it is in, and leaves the install in a state a new update can start from:
//   · the download of this server is cut off;
//   · the applier process (npm install / build included) is killed — only when its pid, read from the status file, is a live Node process;
//   · files it had already replaced are put back by a rollback process from the journal (apply-update.mjs --rollback 1): it runs on its own, so the
//     status says `rolling-back` until it is done and the caller starts the next update after that;
//   · the staging folder is removed and the status becomes `failed` (nothing was touched) or `rolled-back`.
// Safe to call when nothing is running: it just clears a stale status.
export async function forceStopUpdate(overrides: Partial<ForceStopDeps> = {}): Promise<UpdateForceResultType> {
  const deps = { ...defaultForceDeps(), ...overrides };
  const stateDir = join(deps.installRoot, STATE_DIR);
  const stopped: string[] = [];
  const progress = readRawProgress(deps.installRoot);

  if (deps.downloads.current) {
    deps.downloads.current.abort();
    deps.downloads.current = null;
    stopped.push('скачивание');
  }

  const applierPid = progress && ACTIVE_PHASES.includes(progress.phase) ? progress.pid : undefined;

  if (applierPid && applierPid !== process.pid && deps.isAlive(applierPid) && deps.isNodeProcess(applierPid)) {
    deps.killTree(applierPid);

    for (let attempt = 0; attempt < 20 && deps.isAlive(applierPid); attempt++) await deps.wait(100);

    stopped.push('процесс обновления');
  }

  rmSync(join(stateDir, 'staging'), { recursive: true, force: true });

  const journalPath = join(stateDir, 'journal.log');
  const touchedFiles = existsSync(journalPath) && readFileSync(journalPath, 'utf-8').trim().length > 0;
  const base = { releaseId: progress?.releaseId ?? null, startedAt: progress?.startedAt ?? new Date(deps.now()).toISOString() };
  const write = (phase: UpdateProgressType['phase'], message: string) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'status.json'), JSON.stringify({ ...base, phase, message, updatedAt: new Date(deps.now()).toISOString() }));
  };

  if (touchedFiles) {
    write('rolling-back', 'Остановлено вручную — возвращаю файлы прежней версии…');
    deps.launch(join(REPORTS_ROOT, 'scripts', 'apply-update.mjs'), ['--root', deps.installRoot, '--rollback', '1'], join(stateDir, 'update.log'));

    return { stopped, rollingBack: true };
  }

  write('failed', stopped.length > 0 ? 'Обновление остановлено вручную.' : 'Прежнее состояние обновления сброшено.');

  return { stopped, rollingBack: false };
}
