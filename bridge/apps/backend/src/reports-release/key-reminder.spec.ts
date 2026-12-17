import {
  dueReminders,
  REMINDER_EVERY_MS,
  type ReminderState,
} from './key-reminder';

const NOW = new Date('2026-12-17T09:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const DAY = 24 * 3_600_000;

const on = { enabled: true, keyIds: ['7caf9990'], invalid: 0 };
const off = { enabled: false, keyIds: [], invalid: 0 };
const fresh = (over: Partial<ReminderState> = {}): ReminderState => ({
  sentAt: {},
  seenEnabled: false,
  ...over,
});

describe('dueReminders', () => {
  it('reminds about the backup the first time signing is seen on, with the commands to run', () => {
    const [reminder, ...rest] = dueReminders(on, fresh(), NOW);

    expect(rest).toEqual([]);
    expect(reminder).toMatchObject({ kind: 'backup', urgent: false });
    expect(reminder.text).toContain('7caf9990');
    expect(reminder.text).toContain('ЧТО СДЕЛАТЬ');
    expect(reminder.text).toContain('ls -l ~/.pipe-release-keys');
    expect(reminder.text).toContain('/api/v1/reports-release/signing');
    expect(reminder.text).toContain('REPORTS_RELEASE_KEY_REMINDER=off');
  });

  it('stays quiet until a quarter has passed, then reminds again', () => {
    const state = (days: number) =>
      fresh({ seenEnabled: true, sentAt: { backup: ago(days * DAY) } });

    expect(dueReminders(on, state(89), NOW)).toEqual([]);
    expect(dueReminders(on, state(91), NOW).map((r) => r.kind)).toEqual([
      'backup',
    ]);
    expect(REMINDER_EVERY_MS.backup).toBe(90 * DAY);
  });

  it('says at once, and urgently, that a key does not read — and names the ones that do', () => {
    const [reminder] = dueReminders(
      { enabled: true, keyIds: ['7caf9990'], invalid: 1 },
      fresh({ seenEnabled: true, sentAt: { backup: ago(DAY) } }),
      NOW,
    );

    expect(reminder).toMatchObject({ kind: 'invalid', urgent: true });
    expect(reminder.text).toContain('не читается ключей');
    expect(reminder.text).toContain('7caf9990');
    expect(reminder.text).toContain('ЧТО СДЕЛАТЬ');
  });

  it('says an unreadable key only once a week', () => {
    const status = { enabled: true, keyIds: ['7caf9990'], invalid: 1 };
    const state = (days: number) =>
      fresh({
        seenEnabled: true,
        sentAt: { backup: ago(DAY), invalid: ago(days * DAY) },
      });

    expect(dueReminders(status, state(3), NOW)).toEqual([]);
    expect(dueReminders(status, state(8), NOW).map((r) => r.kind)).toEqual([
      'invalid',
    ]);
  });

  it('says every key being unreadable means releases are not signed', () => {
    const [reminder] = dueReminders(
      { enabled: false, keyIds: [], invalid: 2 },
      fresh(),
      NOW,
    );

    expect(reminder.kind).toBe('invalid');
    expect(reminder.text).toContain('НЕ подписываются');
  });

  it('says signing that was on and is now off, urgently, with where to put the key back', () => {
    const [reminder, ...rest] = dueReminders(
      off,
      fresh({ seenEnabled: true }),
      NOW,
    );

    expect(rest).toEqual([]);
    expect(reminder).toMatchObject({ kind: 'vanished', urgent: true });
    expect(reminder.text).toContain(
      'deploy-cloud.sh set REPORTS_RELEASE_SIGNING_KEYS',
    );
    expect(reminder.text).toContain(
      'secrets.sh set REPORTS_RELEASE_SIGNING_KEYS',
    );
    expect(reminder.text).toContain('ЧТО СДЕЛАТЬ');
  });

  it('says nothing about a bridge that never signed, and repeats «vanished» only weekly', () => {
    expect(dueReminders(off, fresh(), NOW)).toEqual([]);
    expect(
      dueReminders(
        off,
        fresh({ seenEnabled: true, sentAt: { vanished: ago(2 * DAY) } }),
        NOW,
      ),
    ).toEqual([]);
    expect(
      dueReminders(
        off,
        fresh({ seenEnabled: true, sentAt: { vanished: ago(8 * DAY) } }),
        NOW,
      ).map((r) => r.kind),
    ).toEqual(['vanished']);
  });
});
