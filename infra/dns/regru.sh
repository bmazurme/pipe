#!/usr/bin/env bash
#
# REG.API for the project's DNS zone — the settings loader around regru.py (read its header for the commands).
#
#   regru.sh nop | records [TYPE] | soa | set-a NAME IP | set-txt NAME TEXT | add-txt … | remove-txt … | backup FILE | query NAME TYPE | wait NAME TYPE VALUE
#
# Settings come from $REGRU_ENV_FILE (default /etc/pipe-dns.env, else ~/.pipe-secrets/regru/env), a plain KEY=VALUE file that must not be world-readable:
#   REGRU_USER=…   REGRU_PASS=… (the older file calls it PASS)   REGRU_CERT=/path/pipe-dns.crt   REGRU_KEY=/path/pipe-dns.key   REGRU_DOMAIN=ntlstl.dev
# When REGRU_CERT is not set, pipe-dns.crt / pipe-dns.key next to the settings file are used if they exist.
# REG.API answers only to the home address (89.207.218.46): run this on white, or from elsewhere through a tunnel (ALL_PROXY=socks5h://127.0.0.1:PORT).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

ENV_FILE="${REGRU_ENV_FILE:-}"
if [ -z "$ENV_FILE" ]; then
  if [ -r /etc/pipe-dns.env ]; then ENV_FILE=/etc/pipe-dns.env; else ENV_FILE="$HOME/.pipe-secrets/regru/env"; fi
fi
if [ -r "$ENV_FILE" ]; then
  mode="$(stat -c %a "$ENV_FILE" 2>/dev/null || stat -f %Lp "$ENV_FILE")"
  case "${mode: -2}" in 00) ;; *) echo "WARNING: $ENV_FILE is readable by others (mode $mode) — it holds the REG.API password" >&2;; esac
  # A plain KEY=VALUE file, read as data — never executed (a password may hold ", $, & or `). Only these keys; a value already in the environment wins.
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue;; esac
    key="${line%%=*}"; value="${line#*=}"
    case "$key" in REGRU_USER|REGRU_PASS|PASS|REGRU_CERT|REGRU_KEY|REGRU_DOMAIN|REGRU_BASE|REGRU_NS) ;; *) continue;; esac
    case "$value" in \"*\") value="${value#\"}"; value="${value%\"}";; \'*\') value="${value#\'}"; value="${value%\'}";; esac
    [ -n "${!key:-}" ] || export "$key=$value"
  done < "$ENV_FILE"
fi
export REGRU_PASS="${REGRU_PASS:-${PASS:-}}"
unset PASS
dir="$(dirname "$ENV_FILE")"
[ -n "${REGRU_CERT:-}" ] || { [ -r "$dir/pipe-dns.crt" ] && [ -r "$dir/pipe-dns.key" ] && export REGRU_CERT="$dir/pipe-dns.crt" REGRU_KEY="$dir/pipe-dns.key"; } || true
exec python3 "$HERE/regru.py" "$@"
