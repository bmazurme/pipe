import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { syncStatePaths } from '@pipe/protocol/state';

// Everything sync-cli reads/writes lives next to the CLI itself (this repo),
// not in whatever directory the user happens to run it from.
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// SYNC_HOME relocates the state files (config, credentials, state, agent work dir);
// tests point it at a temp dir. Dictionaries stay relative to the CLI itself.
const STATE_PATHS = syncStatePaths(ROOT_DIR);

export const CONFIG_PATH = STATE_PATHS.config;
export const CREDENTIALS_PATH = STATE_PATHS.credentials;
export const STATE_PATH = STATE_PATHS.state;
export const AGENT_STATE_PATH = STATE_PATHS.agentState;
export const GITLAB_WORKER_STATE_PATH = STATE_PATHS.gitlabWorkerState;
export const AGENT_WORK_DIR = STATE_PATHS.agentWorkDir;
export const DICTIONARIES_DIR = path.join(ROOT_DIR, 'dictionaries');

export function resolveFromRoot(ref: string): string {
  return path.isAbsolute(ref) ? ref : path.join(ROOT_DIR, ref);
}

export function resolveDictionaryPath(dictionaryRef: string): string {
  return resolveFromRoot(dictionaryRef);
}
