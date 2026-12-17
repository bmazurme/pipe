import type { Request, Response } from 'express';

import { assertSelfUpdatable, forceStopUpdate, readProgress, readRollbackInfo, startRollback, startUpdate } from './apply';
import { updateChecker } from './check';

// GET /api/update/status[?refresh=1] — { type: 'message', data: UpdateStatusType }, like /api/version.
export async function handleUpdateStatus(req: Request, res: Response) {
  const status = await updateChecker.status({ refresh: req.query.refresh === '1' });
  let selfUpdate = { available: true, reason: null as string | null };

  try {
    assertSelfUpdatable();
  } catch (error) {
    selfUpdate = { available: false, reason: error instanceof Error ? error.message : String(error) };
  }

  res.json({ type: 'message', data: { ...status, selfUpdate, rollback: readRollbackInfo() } });
}

// GET /api/update/progress — where a running (or the last) update stands: { type: 'message', data: UpdateProgressType | null }.
export function handleUpdateProgress(_req: Request, res: Response) {
  res.json({ type: 'message', data: readProgress() });
}

// POST /api/update/apply — starts downloading the newest release and answers at once; checking, unpacking and launching go on in the background.
// JSON only: a page on another site can send a plain form POST to a local address, but not a JSON one without CORS allowing it.
export async function handleApplyUpdate(req: Request, res: Response) {
  if (!req.is('application/json')) {
    res.status(415).json({ type: 'error', data: 'Ожидался JSON-запрос' });
    return;
  }

  try {
    const { releaseId } = await startUpdate();

    res.json({ type: 'message', data: { releaseId } });
  } catch (error) {
    console.error('Apply update error:', error);
    res.json({ type: 'error', data: error instanceof Error ? error.message : 'Unknown error' });
  }
}

// POST /api/update/force — «stop and start again»: stops a running (or hung) update, undoes what it had changed and answers what it did. The next
// update is started by the caller (POST /api/update/apply) once the progress no longer says `rolling-back`. Same JSON-only rule as apply.
export async function handleForceStopUpdate(req: Request, res: Response) {
  if (!req.is('application/json')) {
    res.status(415).json({ type: 'error', data: 'Ожидался JSON-запрос' });
    return;
  }

  try {
    assertSelfUpdatable();
    res.json({ type: 'message', data: await forceStopUpdate() });
  } catch (error) {
    console.error('Force stop update error:', error);
    res.json({ type: 'error', data: error instanceof Error ? error.message : 'Unknown error' });
  }
}

// POST /api/update/rollback — goes back to the version before the last update, from the backup that update left: no download. Answers at once;
// the work goes on in the applier process and shows in /api/update/progress. JSON only, like apply.
export function handleRollbackUpdate(req: Request, res: Response) {
  if (!req.is('application/json')) {
    res.status(415).json({ type: 'error', data: 'Ожидался JSON-запрос' });
    return;
  }

  try {
    res.json({ type: 'message', data: startRollback() });
  } catch (error) {
    console.error('Rollback update error:', error);
    res.json({ type: 'error', data: error instanceof Error ? error.message : 'Unknown error' });
  }
}
