import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Everything sync-cli reads/writes lives next to the CLI itself (this repo),
// not in whatever directory the user happens to run it from.
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// SYNC_HOME relocates the state files (config, credentials, state, agent work dir);
// tests point it at a temp dir. Dictionaries stay relative to the CLI itself.
const STATE_DIR = process.env.SYNC_HOME ? path.resolve(process.env.SYNC_HOME) : ROOT_DIR;

export const CONFIG_PATH = path.join(STATE_DIR, 'sync.config.json');
export const CREDENTIALS_PATH = path.join(STATE_DIR, '.sync-credentials.json');
export const STATE_PATH = path.join(STATE_DIR, '.sync-state.json');
export const AGENT_STATE_PATH = path.join(STATE_DIR, '.sync-agent-state.json');
export const GITLAB_WORKER_STATE_PATH = path.join(STATE_DIR, '.gitlab-worker-state.json');
export const AGENT_WORK_DIR = path.join(STATE_DIR, '.agent-work');
export const DICTIONARIES_DIR = path.join(ROOT_DIR, 'dictionaries');

export function resolveFromRoot(ref: string): string {
  return path.isAbsolute(ref) ? ref : path.join(ROOT_DIR, ref);
}

export function resolveDictionaryPath(dictionaryRef: string): string {
  return resolveFromRoot(dictionaryRef);
}
