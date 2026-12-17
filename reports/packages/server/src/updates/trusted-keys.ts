// The public keys this reports trusts to sign the releases it installs on itself (see release-signature.ts).
//
// Each is an Ed25519 public key as base64 of its SPKI DER, as `node scripts/release-keys.mjs generate` prints it. A release is
// installed when ANY ONE of them verifies one of its signatures — a pool, so a key can be retired without a day when nothing updates.
//
// EMPTY (the default) = updates are not checked for a signature: reports installs an unsigned release and says so in its log.
// Put at least one key here, and bridge's REPORTS_RELEASE_SIGNING_KEYS the matching private one, to turn the check on.
//
// This is a .ts file on purpose: an update keeps every .json under src/ as the owner's data, but replaces code, so a release signed with the
// old key can bring the NEW key's list — that is how a key is rotated (add the new one beside the old, release, and only then drop the old).
export const TRUSTED_RELEASE_KEYS: readonly string[] = [
  // 7caf9990 — active: bridge signs with it
  'MCowBQYDK2VwAyEAFuvQdjit3XpTFHlIM48xGEmTLAginCtURNSROo24gyw=',
  // 895ad03f — spare: its private half is kept off bridge; put it in REPORTS_RELEASE_SIGNING_KEYS to rotate
  'MCowBQYDK2VwAyEAWymVSizBG2f5a5R0O2O86nvenLKYXHlHzgpmz7hL00c=',
];
