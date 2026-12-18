import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { addIssueNote } from '@pipe/protocol/gitlabClient';
import { notify } from '@pipe/protocol/notify';
import { assertNoSymlinkOnPath, resolveInDir } from '@pipe/protocol/resolveInDir';

import { BridgeClient } from '../bridgeClient.js';
import { findProject, loadConfig } from '../config.js';
import { type Dictionary, loadOptionalDictionary, localTransform } from '../dictionary.js';
import { loadCredentialsOrEmpty } from '../credentials.js';
import { logFilePreview, previewStatus, type PreviewStatus } from '../dryRunPreview.js';
import { decryptBuffer } from '../encryption.js';
import { isGitTreeClean } from '../gitStatus.js';
import { checkoutTaskBranch } from '../gitWorktree.js';
import { extractIssue, extractIssueArchive, ISSUE_FILE_NAME } from '../issuePack.js';
import { resolveFromRoot } from '../paths.js';
import { log } from '../log.js';
import { writeParcelFiles } from '../writeParcelFiles.js';

// --dry-run writes nothing, deletes nothing and posts nothing, so the options
// that act on the result are refused up front rather than silently ignored.
function assertDryRunCompatible(options: { watch?: string; checkout?: boolean; comment?: string }): void {
  const clashing = [
    options.watch !== undefined && '--watch',
    options.checkout && '--checkout',
    options.comment !== undefined && '--comment',
  ].filter((flag): flag is string => Boolean(flag));
  if (clashing.length > 0) {
    throw new Error(
      `--dry-run cannot be combined with ${clashing.join(' or ')}: it writes nothing and leaves the parcel on bridge.`,
    );
  }
}

// Lists what the result would add or change, without touching the project.
// The same path checks as the real pull run first, so a parcel the real pull
// would reject is rejected here too. ISSUE.md is compared by existence only:
// its "Pulled:" footer is stamped with the current time on every write.
function logPullPreview(
  projectPath: string,
  parcelName: string,
  manifest: { issueIid: string; issueTitle: string; branch: string },
  files: { relPath: string; content: string }[],
  assets: { relPath: string }[],
  legacyManifest: boolean,
  dictionary: Dictionary,
): void {
  const transform = localTransform(dictionary);
  const destinations = files.map((file) => resolveInDir(projectPath, file.relPath));
  const assetDestinations = assets.map((asset) => resolveInDir(projectPath, asset.relPath));
  for (const destination of [...destinations, ...assetDestinations]) assertNoSymlinkOnPath(projectPath, destination);

  const previews: { relPath: string; status: PreviewStatus }[] = files.map((file, i) => ({
    relPath: file.relPath,
    status: previewStatus(destinations[i], transform(file.content)),
  }));
  if (!legacyManifest) {
    const issueFile = path.join(projectPath, ISSUE_FILE_NAME);
    previews.push({ relPath: ISSUE_FILE_NAME, status: existsSync(issueFile) ? 'changed' : 'new' });
  }

  log.info(`Dry run — nothing will be written and "${parcelName}" stays on bridge.`);
  if (legacyManifest) {
    log.info('Legacy manifest: no issue title or branch is available for it.');
  } else {
    log.info(`Issue #${manifest.issueIid}: ${transform(manifest.issueTitle)}`);
    log.info(`Branch: ${manifest.branch}`);
  }
  log.info(`Assets: ${assets.length}`);
  logFilePreview(previews);

  const count = (status: PreviewStatus): number => previews.filter((p) => p.status === status).length;
  log.info(
    `Would add ${count('new')}, change ${count('changed')} and leave ${count('unchanged')} unchanged in ${projectPath}.`,
  );
}

interface CommentTarget {
  apiUrl: string;
  token: string;
  template: string;
}

// Checked before anything is downloaded, so a misconfigured --comment never
// consumes the parcel.
function resolveCommentTarget(comment: string | undefined): CommentTarget | undefined {
  if (comment === undefined) return undefined;
  if (!comment.trim()) throw new Error('--comment expects a non-empty text.');

  const apiUrl = loadConfig().gitlab?.apiUrl;
  if (!apiUrl) {
    throw new Error(
      'GitLab is not configured — --comment needs "gitlab": { "apiUrl": "https://<host>/api/v4" } in sync.config.json.',
    );
  }

  const { gitlabToken } = loadCredentialsOrEmpty();
  if (!gitlabToken) {
    throw new Error('Not logged in to GitLab — --comment needs it. Run "sync-cli login-gitlab <token>" first.');
  }

  return { apiUrl, token: gitlabToken, template: comment };
}

// Returns true once a parcel was found and pulled, false when there's
// nothing on bridge yet — the shape --watch below polls on.
export async function tryPullOnce(
  name: string,
  projectId: string,
  iid: string,
  options: { force?: boolean; checkout?: boolean; dryRun?: boolean },
  commentTarget?: CommentTarget,
): Promise<boolean> {
  const config = loadConfig();
  const project = findProject(config, name);

  // A dry run writes nothing, so a dirty tree is no reason to stop it.
  if (!options.force && !options.dryRun && !isGitTreeClean(project.path)) {
    throw new Error(
      `${project.path} has uncommitted changes — commit/stash them first, or re-run with --force ` +
        'to overwrite anyway.',
    );
  }

  const dictionary = loadOptionalDictionary(project.dictionary);
  const client = new BridgeClient(config.bridge.apiUrl);

  // Matched by addressing metadata (IMPROVEMENTS_TECH.md 2.3), not by
  // filename — a filename-only match couldn't tell this task's *result*
  // apart from its own outbound parcel (agent-runner uploads both under
  // the exact same issueParcelName()), if the outbound one were ever still
  // sitting in storage (e.g. never downloaded) when the result arrives.
  const candidates = (await client.listFiles({ channel: 'issue', taskKey: `${projectId}:${iid}`, direction: 'result' }))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const newest = candidates[0];
  if (!newest) {
    log.info(`Nothing to pull for issue #${iid} (project ${projectId}) — no one has pushed it yet.`);
    return false;
  }

  const isEncrypted = newest.originalName.endsWith('.enc');
  // peek, not download: every step below can still fail, and /download deletes
  // the parcel server-side. It is deleted only once the files are written.
  const downloaded = await client.peek(newest.id);

  let buffer = downloaded;
  if (isEncrypted) {
    if (!project.privateKeyPath) {
      throw new Error(
        `"${newest.originalName}" is encrypted, but project "${name}" has no privateKeyPath configured ` +
          'in sync.config.json.',
      );
    }
    buffer = decryptBuffer(downloaded, readFileSync(resolveFromRoot(project.privateKeyPath), 'utf-8'));
  }

  const { manifest, files, assets, legacyManifest } = extractIssueArchive(buffer);

  if (options.dryRun) {
    logPullPreview(project.path, newest.originalName, manifest, files, assets, legacyManifest, dictionary);
    return true;
  }

  // Before anything is written (and so before the delete below): a branch
  // that can't be checked out leaves the parcel on bridge for another try.
  if (options.checkout) {
    const branch = legacyManifest || !manifest.branch ? '' : localTransform(dictionary)(manifest.branch);
    if (!branch) {
      throw new Error(
        `"${newest.originalName}" carries no branch name (legacy or empty manifest) — --checkout needs one. ` +
          'The parcel is left on bridge; re-run without --checkout to pull it into the current branch.',
      );
    }
    checkoutTaskBranch(project.path, branch, project.baseBranch ?? 'main');
    log.info(`Checked out ${branch}`);
  }

  // Validate asset paths up front too, so a bad parcel writes nothing at all.
  const assetDestinations = assets.map((asset) => resolveInDir(project.path, asset.relPath));
  for (const destination of assetDestinations) assertNoSymlinkOnPath(project.path, destination);
  writeParcelFiles(project.path, files, localTransform(dictionary));

  if (legacyManifest) {
    log.info(
      `Warning: "${newest.originalName}" used the legacy ${'__sync_manifest__.json'} format — ` +
        'no issue title/description/branch is available for it.',
    );
    // No ISSUE.md to list them in, but binary results still belong on disk.
    assets.forEach((asset, i) => {
      mkdirSync(path.dirname(assetDestinations[i]), { recursive: true });
      writeFileSync(assetDestinations[i], Buffer.from(asset.base64, 'base64'));
    });
  } else {
    const issueFile = extractIssue(project.path, manifest, dictionary, newest.id, assets);
    log.info(`Issue #${manifest.issueIid}: ${issueFile.title}`);
    if (issueFile.description) log.info(issueFile.description);
    log.info(`Branch: ${manifest.branch}`);
    log.info(`Issue text extracted to ${issueFile.path}`);
  }

  await client.delete(newest.id);

  log.info(
    `Pulled ${files.length} files and ${assets.length} assets into ${project.path}${isEncrypted ? ' (decrypted)' : ''}.`,
  );

  if (commentTarget) {
    const branch = legacyManifest || !manifest.branch ? '' : localTransform(dictionary)(manifest.branch);
    if (!branch) log.warn('Warning: the parcel has no branch — {{branch}} in --comment is left empty.');
    const body = commentTarget.template.split('{{branch}}').join(branch);
    try {
      await addIssueNote(commentTarget.apiUrl, commentTarget.token, projectId, iid, body);
      log.info(`Posted a comment on issue #${iid} (project ${projectId}).`);
    } catch (error: unknown) {
      // The files are written and the parcel is gone — failing here would only mislead.
      log.warn(
        `Warning: the comment was not posted to issue #${iid}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function pullIssueCommand(
  name: string,
  projectId: string,
  iid: string,
  options: { force?: boolean; watch?: string; comment?: string; checkout?: boolean; dryRun?: boolean },
): Promise<void> {
  if (options.dryRun) assertDryRunCompatible(options);
  const commentTarget = resolveCommentTarget(options.comment);

  if (!options.watch) {
    await tryPullOnce(name, projectId, iid, options, commentTarget);
    return;
  }

  const intervalSec = Number(options.watch);
  if (!Number.isFinite(intervalSec) || intervalSec <= 0) {
    throw new Error(`--watch expects a positive number of seconds, got "${options.watch}".`);
  }

  log.info(`Watching for issue #${iid} (project ${projectId})'s result every ${intervalSec}s. Ctrl+C to stop.`);
  await watchForResult(intervalSec, {
    pullOnce: () => tryPullOnce(name, projectId, iid, options, commentTarget),
    onFound: () =>
      notify('Result ready', `Issue #${iid} (project ${projectId}) pulled into ${findProject(loadConfig(), name).path}.`),
  });
}

// Polls until pullOnce reports a pull. A thrown error (network blip, bridge
// 5xx, dirty tree) is logged and retried on the next tick — this mode exists
// to wait unattended, so it must not exit on a transient failure.
export async function watchForResult(
  intervalSec: number,
  deps: {
    pullOnce: () => Promise<boolean>;
    onFound: () => void;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<void> {
  const wait = deps.sleep ?? sleep;
  for (;;) {
    try {
      if (await deps.pullOnce()) {
        deps.onFound();
        return;
      }
    } catch (error: unknown) {
      log.error(error instanceof Error ? error.message : error);
    }
    await wait(intervalSec * 1000);
  }
}
