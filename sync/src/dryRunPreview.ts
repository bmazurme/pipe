import { existsSync, readFileSync } from 'node:fs';

import { log } from './log.js';

const DRY_RUN_PREVIEW_LIMIT = 20;

export type PreviewStatus = 'new' | 'changed' | 'unchanged';

// Shared by push, push-issue and pull-issue --dry-run: the first 20 paths at
// info level, the rest at debug (-v). `status` is set by pull-issue, which
// compares each file with what is on disk. `leakCount` is omitted by pull,
// which has no leak scan.
export function logFilePreview(files: { relPath: string; status?: PreviewStatus }[], leakCount?: number): void {
  const preview = files.slice(0, DRY_RUN_PREVIEW_LIMIT);
  const format = (f: { relPath: string; status?: PreviewStatus }): string =>
    f.status ? `  ${f.status.padEnd(9)} ${f.relPath}` : `  ${f.relPath}`;
  for (const f of preview) log.info(format(f));
  if (files.length > preview.length) {
    log.info(`  … and ${files.length - preview.length} more (use -v to list all)`);
    for (const f of files.slice(preview.length)) log.debug(format(f));
  }
  if (leakCount !== undefined) {
    log.info(leakCount > 0 ? `Leak findings: ${leakCount}` : 'Leak findings: none');
  }
}

// Compares the content a pull would write with the file already at destination.
export function previewStatus(destination: string, content: string): PreviewStatus {
  if (!existsSync(destination)) return 'new';
  return readFileSync(destination, 'utf-8') === content ? 'unchanged' : 'changed';
}
