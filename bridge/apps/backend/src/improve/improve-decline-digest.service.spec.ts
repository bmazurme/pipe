import {
  DIGEST_DAYS,
  ImproveDeclineDigestService,
  mondayOf,
} from './improve-decline-digest.service';
import { summarizeClosed, summarizeProposals } from './proposal-stats';

// 2026-11-30 is a Monday. Moscow is UTC+3: 05:59Z is 08:59 there, 06:00Z is 09:00.
const MONDAY_EARLY = new Date('2026-11-30T05:59:00Z');
const MONDAY_NINE = new Date('2026-11-30T06:00:00Z');
const TUESDAY = new Date('2026-12-01T12:00:00Z');
const NEXT_MONDAY_NINE = new Date('2026-12-07T06:00:00Z');

const declined = (category: string, reason: string) => ({
  category,
  declined: { reason },
});
const talkative = () => ({
  proposals: summarizeProposals([
    declined('security', 'too-small'),
    declined('security', 'wrong'),
    { category: 'security', issueNumber: 1 },
    { category: 'tests', issueNumber: 2 },
  ]),
  closed: summarizeClosed([]),
  days: DIGEST_DAYS,
});
const quiet = () => ({
  proposals: summarizeProposals([{ category: 'tests' }]),
  closed: summarizeClosed([]),
  days: DIGEST_DAYS,
});

function make(
  options: {
    users?: number[];
    lastWeek?: string | null;
    view?: () => object;
    sendResult?: boolean | Error;
  } = {},
) {
  const users = (options.users ?? [1]).map((userId) => ({ userId }));
  const builder = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    getRawMany: jest.fn().mockResolvedValue(users),
  };
  const runs = { createQueryBuilder: jest.fn().mockReturnValue(builder) };
  const settings = {
    findOne: jest
      .fn()
      .mockResolvedValue(
        options.lastWeek === undefined
          ? null
          : { lastDeclineDigestWeek: options.lastWeek },
      ),
    upsert: jest.fn().mockResolvedValue(undefined),
  };
  const quality = {
    proposals: jest
      .fn()
      .mockImplementation(async () => (options.view ?? talkative)()),
  };
  const notifier = {
    send: jest.fn().mockImplementation(async () => {
      if (options.sendResult instanceof Error) throw options.sendResult;

      return options.sendResult ?? true;
    }),
  };
  const service = new ImproveDeclineDigestService(
    runs as never,
    settings as never,
    quality as never,
    notifier as never,
  );

  return { service, settings, quality, notifier };
}

describe('ImproveDeclineDigestService.isDue', () => {
  it('is not due on Monday before nine in the morning in Moscow, and is due from then on', () => {
    expect(ImproveDeclineDigestService.isDue(MONDAY_EARLY)).toBe(false);
    expect(ImproveDeclineDigestService.isDue(MONDAY_NINE)).toBe(true);
    expect(ImproveDeclineDigestService.isDue(TUESDAY)).toBe(true);
  });
});

describe('mondayOf', () => {
  it('is the Monday of the Moscow week: a Sunday late evening there is still the old week, and a Monday small hour is already the new one', () => {
    expect(mondayOf(new Date('2026-11-29T20:59:00Z'))).toBe('2026-11-23'); // Sunday 23:59 in Moscow
    expect(mondayOf(new Date('2026-11-29T21:00:00Z'))).toBe('2026-11-30'); // Monday 00:00 in Moscow
    expect(mondayOf(new Date('2026-12-03T10:00:00Z'))).toBe('2026-11-30');
  });
});

describe('ImproveDeclineDigestService.sweep', () => {
  it('sends the message once the week is due, and remembers the week (the Monday, Moscow) before sending', async () => {
    const { service, settings, quality, notifier } = make();

    expect(await service.sweep(MONDAY_NINE)).toBe(1);
    expect(quality.proposals).toHaveBeenCalledWith(1, DIGEST_DAYS);
    expect(settings.upsert).toHaveBeenCalledWith(
      { userId: 1, lastDeclineDigestWeek: '2026-11-30' },
      ['userId'],
    );
    expect(settings.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      notifier.send.mock.invocationCallOrder[0],
    );
    expect(notifier.send.mock.calls[0][0]).toContain('что вы не принимаете');
  });

  it('does nothing on Monday before nine, and nothing twice in one week', async () => {
    const early = make();

    expect(await early.service.sweep(MONDAY_EARLY)).toBe(0);
    expect(early.notifier.send).not.toHaveBeenCalled();
    expect(early.settings.upsert).not.toHaveBeenCalled();

    const done = make({ lastWeek: '2026-11-30' });

    expect(await done.service.sweep(TUESDAY)).toBe(0);
    expect(done.notifier.send).not.toHaveBeenCalled();
    expect(done.quality.proposals).not.toHaveBeenCalled();
  });

  it('goes out again the next week', async () => {
    const { service, notifier } = make({ lastWeek: '2026-11-30' });

    expect(await service.sweep(NEXT_MONDAY_NINE)).toBe(1);
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when there is too little to say — and still marks the week, so it is not worked out again every hour', async () => {
    const { service, settings, notifier } = make({ view: quiet });

    expect(await service.sweep(MONDAY_NINE)).toBe(0);
    expect(notifier.send).not.toHaveBeenCalled();
    expect(settings.upsert).toHaveBeenCalledTimes(1);
  });

  it('a send that fails is not retried until next week, and does not throw', async () => {
    const { service, settings } = make({
      sendResult: new Error('telegram down'),
    });

    expect(await service.sweep(MONDAY_NINE)).toBe(0);
    expect(settings.upsert).toHaveBeenCalledTimes(1);
  });

  it('goes through every account that has analyses, each with its own week', async () => {
    const { service, notifier } = make({ users: [1, 2] });

    expect(await service.sweep(MONDAY_NINE)).toBe(2);
    expect(notifier.send).toHaveBeenCalledTimes(2);
  });
});
