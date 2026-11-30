import { describe, expect, it } from 'vitest';

import { leakBlockDetails } from './leak-block';

describe('leakBlockDetails', () => {
  it('takes where and what out of the credentials stop', () => {
    const message =
      'leakScanStrict: found 1 key(s) in the parcel — push aborted: ci/scripts/update-versions.sh:14 — пароль в адресе (https://oauth2:***@). ' +
      'If it is a false alarm (a variable, an example), push again with «Всё равно отправить»; if it is a real value, add it to the dictionary (Purge) so it is replaced.';

    expect(leakBlockDetails(message)).toBe('ci/scripts/update-versions.sh:14 — пароль в адресе (https://oauth2:***@)');
  });

  it('keeps several findings together', () => {
    const message = 'leakScanStrict: found 5 key(s) in the parcel — push aborted: a:1 — x (a***); b:2 — y (b***); …. If it is a false alarm (a variable, an example), push again';

    expect(leakBlockDetails(message)).toBe('a:1 — x (a***); b:2 — y (b***); …');
  });

  it("is empty for the broad check, which only says how many, but still a leak stop", () => {
    expect(leakBlockDetails('leakScanStrict: 3 possible leak(s) found — push aborted. If it is a false alarm, push again with «Всё равно отправить»;')).toBe('');
  });

  it('is null for any other failure', () => {
    expect(leakBlockDetails('Сначала выполните init — ветка ещё не создана')).toBeNull();
  });
});
