#!/usr/bin/env bash
#
# The bridge file bucket (Garage, STORAGE_DRIVER=s3) ↔ a plain directory, ON a board (white or red). The VM keeps its files in a local volume (STORAGE_DRIVER=local); both drivers
# address a file by the same relative name (`<uuid>.zip`, `promo/landing/<uuid>.zip`, `chat/<uuid>.png`), so a switch moves files by copying directories: this script is the
# bucket's half of that. uploads-sync.sh runs it on white over ssh (`sudo bash -s -- <mode> <dir> < bucket-copy.sh`); promote-pi-red.sh runs it on red (prepare-red.sh installs it).
#
#   bucket-copy.sh driver          # prints `s3` or `local` — what the board's bridge.env says
#   bucket-copy.sh pull <dir>      # bucket → <dir>   (rclone copy: nothing is deleted anywhere)
#   bucket-copy.sh push <dir>      # <dir> → bucket   (rclone copy --ignore-existing: a name already in the bucket is never overwritten; then rclone check --one-way:
#                                  #   every file of <dir> must be in the bucket with the same bytes, or exit 1)
#
# The key comes from the board's own bridge.env (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY — written by infra/garage/enable-s3-storage.sh) through a
# temp env-file (mode 600, removed on exit): never on a command line, never in a log. rclone is the `rclone/rclone` docker image (no native rclone on the boards).
# Environment: ENV_FILE (default: the owner's ~/.pipe/bridge.env of the user that ran sudo), RCLONE_IMAGE.
set -euo pipefail

MODE="${1:-}"; DIR="${2:-}"
OWNER_HOME="$(getent passwd "${SUDO_USER:-$(id -un)}" 2>/dev/null | cut -d: -f6 || true)"
ENV_FILE="${ENV_FILE:-${OWNER_HOME:-$HOME}/.pipe/bridge.env}"
RCLONE_IMAGE="${RCLONE_IMAGE:-rclone/rclone}"
die() { echo "bucket-copy: $*" >&2; exit 1; }

[ -r "$ENV_FILE" ] || die "no $ENV_FILE"
conf() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }
DRIVER="$(conf STORAGE_DRIVER)"; DRIVER="${DRIVER:-local}"

case "$MODE" in
  driver) echo "$DRIVER"; exit 0;;
  pull|push) ;;
  *) sed -n '3,15p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
[ "$DRIVER" = s3 ] || die "$ENV_FILE does not say STORAGE_DRIVER=s3 — there is no bucket to $MODE"
[ -n "$DIR" ] || die "a directory is required"
for k in S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do [ -n "$(conf $k)" ] || die "$ENV_FILE has no $k"; done

ENVF="$(mktemp)"; chmod 600 "$ENVF"; trap 'rm -f "$ENVF"' EXIT
ENDPOINT="$(conf S3_ENDPOINT)"; BUCKET="$(conf S3_BUCKET)"; REGION="$(conf S3_REGION)"; REGION="${REGION:-garage}"
cat > "$ENVF" <<CONF
RCLONE_CONFIG_GARAGE_TYPE=s3
RCLONE_CONFIG_GARAGE_PROVIDER=Other
RCLONE_CONFIG_GARAGE_ENDPOINT=${ENDPOINT%%,*}
RCLONE_CONFIG_GARAGE_REGION=${REGION}
RCLONE_CONFIG_GARAGE_ACCESS_KEY_ID=$(conf S3_ACCESS_KEY_ID)
RCLONE_CONFIG_GARAGE_SECRET_ACCESS_KEY=$(conf S3_SECRET_ACCESS_KEY)
CONF
mkdir -p "$DIR"
rc() { docker run --rm --network host --env-file "$ENVF" -v "$DIR":/data "$RCLONE_IMAGE" "$@"; }

rc lsd "garage:" >/dev/null 2>&1 || die "cannot reach the bucket's endpoint ${ENDPOINT%%,*} with this key"
if [ "$MODE" = pull ]; then
  rc copy "garage:$BUCKET" /data >/dev/null 2>&1 || die "rclone copy from the bucket failed"
  echo "bucket → $DIR: $(find "$DIR" -type f | wc -l | tr -d ' ') file(s)"
else
  rc copy --ignore-existing /data "garage:$BUCKET" >/dev/null 2>&1 || die "rclone copy into the bucket failed"
  rc check --one-way /data "garage:$BUCKET" >/dev/null 2>&1 || die "the check after the copy found a file of $DIR that is not in the bucket (or differs)"
  echo "$DIR → bucket: every file is there and identical"
fi
