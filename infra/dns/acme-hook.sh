#!/usr/bin/env bash
#
# certbot DNS-01 through REG.API, for names whose port 80 does not reach this machine yet (the bridge names BEFORE the DNS flip — CLOUD-FIRST-PLAN D5):
#
#   certbot certonly --manual --preferred-challenges dns \
#     --manual-auth-hook "/path/acme-hook.sh auth" --manual-cleanup-hook "/path/acme-hook.sh cleanup" -d api.bridge.ntlstl.dev
#
# `auth` adds the TXT record _acme-challenge.<name> = $CERTBOT_VALIDATION and waits until ns1 and ns2 both show it (WAIT_SECS, 120), then a few seconds more
# for the CA's own resolvers; `cleanup` removes that one record (and leaves any other challenge of the same name alone — a wildcard and its apex need two at once).
# It runs where REG.API answers (white): the certificate is then copied to the machine that serves it. Certbot sets CERTBOT_DOMAIN and CERTBOT_VALIDATION.
# Environment: REGRU_SH (the client), WAIT_SECS, SETTLE_SECS (5)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REGRU="${REGRU_SH:-$HERE/regru.sh}"
WAIT_SECS="${WAIT_SECS:-120}"; SETTLE_SECS="${SETTLE_SECS:-5}"
DOMAIN="${REGRU_DOMAIN:-ntlstl.dev}"

[ -n "${CERTBOT_DOMAIN:-}" ] && [ -n "${CERTBOT_VALIDATION:-}" ] || { echo "CERTBOT_DOMAIN / CERTBOT_VALIDATION are not set — this is a certbot hook" >&2; exit 2; }
host="$("$REGRU" relname "$CERTBOT_DOMAIN")"
if [ "$host" = "@" ]; then name="_acme-challenge"; else name="_acme-challenge.$host"; fi

case "${1:-}" in
  auth)
    "$REGRU" add-txt "$name" "$CERTBOT_VALIDATION"
    "$REGRU" wait "$name.$DOMAIN" TXT "$CERTBOT_VALIDATION" "$WAIT_SECS" >/dev/null \
      || { echo "ns1/ns2 did not show the challenge within ${WAIT_SECS}s" >&2; exit 1; }
    sleep "$SETTLE_SECS"
    ;;
  cleanup) "$REGRU" remove-txt "$name" "$CERTBOT_VALIDATION" ;;
  *) echo "usage: acme-hook.sh auth|cleanup (as a certbot --manual hook)" >&2; exit 2;;
esac
