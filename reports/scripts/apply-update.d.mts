export function isPreserved(relPath: string): boolean;
export function isSafeReleasePath(relPath: string): boolean;

export interface ApplyUpdateSummary {
  releaseId: string;
  changed: string[];
  created: string[];
  removed: string[];
  keptAsIs: string[];
  manifestsChanged: boolean;
}

export function applyUpdate(options: {
  installRoot: string;
  stagingDir: string;
  run?: (command: string, args: string[], cwd: string) => void;
  log?: (message: string) => void;
  setStatus?: (phase: string, message: string) => void;
  restart?: () => void;
}): ApplyUpdateSummary;

export const JOURNAL_FILE: string;

export function readJournal(installRoot: string): { touched: string[]; created: string[] } | null;

export function rollbackFromJournal(options: {
  installRoot: string;
  run?: (command: string, args: string[], cwd: string) => void;
  log?: (message: string) => void;
  setStatus?: (phase: string, message: string) => void;
}): { restored: number; removed: number } | null;

export const LAST_UPDATE_FILE: string;

export interface LastUpdate {
  from: string | null;
  fromVersion: string | null;
  to: string;
  toVersion: string | null;
  at: string | null;
  touched: string[];
  created: string[];
}

export function readLastUpdate(installRoot: string): LastUpdate | null;

export function rollbackAvailability(installRoot: string): { available: boolean; reason: string | null; last: LastUpdate | null };

export function rollbackToPrevious(options: {
  installRoot: string;
  run?: (command: string, args: string[], cwd: string) => void;
  log?: (message: string) => void;
  setStatus?: (phase: string, message: string) => void;
}): { restored: number; removed: number; toVersion: string | null; to: string | null };
