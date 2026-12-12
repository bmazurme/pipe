#!/usr/bin/env bash
#
# Runs the `places` stack (the API of places, its Postgres, the Loki stand-in) on the board that holds its data (label places-data=true). Run on white, from this directory:
#
#   ./deploy-places.sh init      # creates ~/.pipe/places.env (mode 600): generates the database password and the JWT secrets, takes the Garage key from places-garage.sh
#   ./deploy-places.sh set KEY   # stores one value, asked for silently (PLACES_YANDEX_ID and PLACES_YANDEX_SECRET — required; and, for the real move, the JWT secrets of the VM so that people stay signed in)
#   ./deploy-places.sh check     # which keys are set — names only, never values
#   ./deploy-places.sh up        # the checks below, then deploys
#   ./deploy-places.sh status    # services and their tasks
#   ./deploy-places.sh down      # removes the stack (the database volume, the network and the images stay)
#
# The API does not start without a Yandex client id, so PLACES_YANDEX_ID / PLACES_YANDEX_SECRET are required too: the real ones (the VM's) for the real thing, any placeholder for a rehearsal.
# `up` refuses when another board holds the data (label places-data), when a failover to another board is active, when the image is not on this board (push-images.sh), or when a required key is
# missing. The file is read as data (KEY=VALUE lines), never executed: a secret may hold characters a shell would act on.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
STACK=places
NETWORK=apps-net
ENV_FILE="${PLACES_ENV_FILE:-$HOME/.pipe/places.env}"
GARAGE_KEY_FILE="${GARAGE_KEY_FILE:-/etc/garage/keys/places.env}"
ME="$(hostname)"
REQUIRED=(PLACES_POSTGRES_PASSWORD PLACES_JWT_SECRET PLACES_REFRESH_JWT_SECRET PLACES_S3_KEY_ID PLACES_S3_SECRET PLACES_YANDEX_ID PLACES_YANDEX_SECRET)
OPTIONAL=(PLACES_S3_HOST PLACES_S3_PORT PLACES_BACK_IMAGE)
KNOWN=("${REQUIRED[@]}" "${OPTIONAL[@]}")

has() { [ -f "$ENV_FILE" ] && grep -q "^$1=." "$ENV_FILE"; }
put() { # key value — replace the line or append it, without echoing the value
  local tmp; tmp="$(mktemp "$(dirname "$ENV_FILE")/.env.XXXXXX")"
  { [ -f "$ENV_FILE" ] && grep -v "^$1=" "$ENV_FILE" || true; } > "$tmp"
  printf '%s=%s\n' "$1" "$2" >> "$tmp"
  mv "$tmp" "$ENV_FILE"; chmod 600 "$ENV_FILE"
}
load_env() { # KEY=VALUE lines of the known keys, exported; a value already in the environment wins
  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue;; esac
    key="${line%%=*}"; value="${line#*=}"
    case " ${KNOWN[*]} " in *" $key "*) ;; *) continue;; esac
    [ -n "${!key:-}" ] || export "$key=$value"
  done < "$ENV_FILE"
}
generate() { case "$1" in PLACES_POSTGRES_PASSWORD) openssl rand -hex 24;; *) openssl rand -hex 48;; esac; }

case "${1:-}" in
  status) docker stack services "$STACK"; docker stack ps "$STACK" --no-trunc --format '{{.Name}}\t{{.CurrentState}}\t{{.Error}}' | head -20; exit 0;;
  down) docker stack rm "$STACK"; echo "removed the stack $STACK (the volume places_pgdata, the network $NETWORK and the images are left)"; exit 0;;
  init)
    umask 077; mkdir -p "$(dirname "$ENV_FILE")"; touch "$ENV_FILE"; chmod 600 "$ENV_FILE"
    for k in PLACES_POSTGRES_PASSWORD PLACES_JWT_SECRET PLACES_REFRESH_JWT_SECRET; do
      if has "$k"; then echo "$k: already set"; else put "$k" "$(generate "$k")"; echo "$k: generated"; fi
    done
    if has PLACES_S3_KEY_ID && has PLACES_S3_SECRET; then echo "PLACES_S3_KEY_ID / PLACES_S3_SECRET: already set"
    else
      keys="$(sudo -n cat "$GARAGE_KEY_FILE" 2>/dev/null)" || { echo "cannot read $GARAGE_KEY_FILE — run ./places-garage.sh first (on white, with sudo)" >&2; exit 1; }
      id="$(printf '%s\n' "$keys" | sed -n 's/^S3_ACCESS_KEY_ID=//p')"; secret="$(printf '%s\n' "$keys" | sed -n 's/^S3_SECRET_ACCESS_KEY=//p')"
      [ -n "$id" ] && [ -n "$secret" ] || { echo "$GARAGE_KEY_FILE has no key in it" >&2; exit 1; }
      put PLACES_S3_KEY_ID "$id"; put PLACES_S3_SECRET "$secret"; echo "PLACES_S3_KEY_ID / PLACES_S3_SECRET: taken from $GARAGE_KEY_FILE (not shown)"
    fi
    echo "next: ./deploy-places.sh set PLACES_YANDEX_ID / PLACES_YANDEX_SECRET (sign-in), then ./deploy-places.sh up (any placeholder values do for a rehearsal)"
    exit 0;;
  set)
    key="${2:?usage: deploy-places.sh set KEY}"
    case " ${KNOWN[*]} " in *" $key "*) ;; *) echo "unknown key $key (known: ${KNOWN[*]})" >&2; exit 2;; esac
    printf 'value for %s (hidden): ' "$key" >&2; read -rs value; echo >&2
    [ -n "$value" ] || { echo "empty value, nothing changed" >&2; exit 1; }
    case "$value" in *[[:space:]]*) echo "value contains whitespace — the file is KEY=value lines" >&2; exit 1;; esac
    umask 077; mkdir -p "$(dirname "$ENV_FILE")"; touch "$ENV_FILE"; put "$key" "$value"; echo "$key: stored"
    exit 0;;
  check)
    for k in "${REQUIRED[@]}"; do has "$k" && echo "set      $k" || echo "MISSING  $k"; done
    for k in "${OPTIONAL[@]}"; do has "$k" && echo "set      $k (optional)" || echo "-        $k (optional)"; done
    exit 0;;
  up) ;;
  *) sed -n '3,12p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac

# The stack does NOT follow the primary board: the database lives in a local volume, and `bridge-primary` moves to another board whenever the VM leads (it did, 2026-12-11: places-db
# restarted on red with an EMPTY volume while the real data stayed on white). The board that holds the data carries the label places-data=true; the first `up` ever puts it on itself.
label="$(docker node inspect self --format '{{index .Spec.Labels "places-data"}}' 2>/dev/null || true)"
if [ "$label" != true ]; then
  holder="$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}} {{index .Spec.Labels "places-data"}}' 2>/dev/null | awk '$2=="true" {print $1}' | head -1 || true)"
  [ -z "$holder" ] || { echo "REFUSED: the data of places lives on $holder (label places-data=true), not on $ME — deploy from there, or move the label on purpose (docker node update --label-rm places-data $holder, after copying the volume)" >&2; exit 1; }
  docker node update --label-add places-data=true self >/dev/null
  echo "labelled $ME places-data=true — the first deploy: the database volume will live here"
fi
other="$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}} {{index .Spec.Labels "failover"}}' 2>/dev/null | awk -v me="$ME" '$2=="active" && $1!=me {print $1}' | head -1 || true)"
[ -z "$other" ] || { echo "REFUSED: a failover to $other is active — deploy from there (infra/failover/README.md)" >&2; exit 1; }

[ -f "$ENV_FILE" ] || { echo "REFUSED: no $ENV_FILE — run ./deploy-places.sh init" >&2; exit 1; }
load_env
missing=(); for k in "${REQUIRED[@]}"; do [ -n "${!k:-}" ] || missing+=("$k"); done
[ ${#missing[@]} -eq 0 ] || { echo "REFUSED: missing in $ENV_FILE: ${missing[*]}" >&2; exit 1; }

PLACES_BACK_IMAGE="${PLACES_BACK_IMAGE:-$(sed -n 's/^ *image: \${PLACES_BACK_IMAGE:-\(.*\)}$/\1/p' "$HERE/places-pi.yml")}"
docker image inspect "$PLACES_BACK_IMAGE" >/dev/null 2>&1 || { echo "REFUSED: the image $PLACES_BACK_IMAGE is not on this board — load it from where it was built: infra/pi-apps/push-images.sh" >&2; exit 1; }
export PLACES_BACK_IMAGE

docker network inspect "$NETWORK" >/dev/null 2>&1 || { docker network create --driver overlay --attachable "$NETWORK" >/dev/null; echo "created the network $NETWORK"; }
docker stack deploy --compose-file "$HERE/places-pi.yml" --resolve-image never "$STACK"
echo "deployed. Check on the LAN: curl -s http://$(hostname -I 2>/dev/null | awk '{print $1}'):3007/   (then: ./places-data.sh to load the data)"
