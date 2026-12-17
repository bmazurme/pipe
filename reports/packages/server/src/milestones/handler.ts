import type { Request, Response } from 'express';
import type { MilestoneInputType, MilestoneUpdateType } from '@reports/shared';

import { withStream } from '../utils/stream';
import {
  addYearMilestones,
  createMilestone,
  listGroups,
  listMilestones,
  parseGroupId,
  parseMilestoneId,
  updateMilestone,
} from './gitlab-milestones';
import { parseYear } from './year-milestones';

type Params = Request<Record<string, string>>;

export async function handleListGroups(req: Params, res: Response) {
  await withStream(res, 'List GitLab groups', async () => listGroups());
}

export async function handleListMilestones(req: Params, res: Response) {
  await withStream(res, 'List milestones', async () => listMilestones(parseGroupId(req.params.groupId)));
}

export async function handleCreateMilestone(req: Params, res: Response) {
  await withStream(res, 'Create milestone', async () => createMilestone(parseGroupId(req.params.groupId), req.body as MilestoneInputType));
}

export async function handleUpdateMilestone(req: Params, res: Response) {
  await withStream(res, 'Update milestone', async () =>
    updateMilestone(parseGroupId(req.params.groupId), parseMilestoneId(req.params.milestoneId), req.body as MilestoneUpdateType));
}

export async function handleAddYearMilestones(req: Params, res: Response) {
  await withStream(res, 'Add year milestones', async () =>
    addYearMilestones(parseGroupId(req.params.groupId), parseYear((req.body as { year?: unknown } | undefined)?.year)));
}
