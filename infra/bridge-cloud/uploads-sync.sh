#!/usr/bin/env bash
#
# bridge's uploaded files between the sites, from a workstation (CLOUD-FIRST-PLAN D8):
#
#   uploads-sync.sh status     # files and bytes in white's volume, the VM's volume, red's two copies — nothing is changed
#   uploads-sync.sh to-vm      # white → the VM's volume.  Stage 8 (and any time before it, to pre-seed: it is a merge, run it again at T-0)
#   uploads-sync.sh to-white   # the VM's volume → white's volume. The way back (switch-to-pi.sh): a merge like to-vm, run with the VM's backend stopped
#   uploads-sync.sh from-vm    # the VM's volume → red's «VM copy» (/srv/uploads-mirror-vm/current): what promote-pi-red.sh merges back
#                              #   into the home volume. The daily timer (vm-uploads-pull-install.sh) does this by itself; this is the by-hand twin
#
# D8's question — «are the files of the local driver and of the S3 driver the same thing?» — is answered yes: a file is addressed by the name bridge
# stores in the database (`<uuid>.zip`, `chat/<uuid>.png`); the local driver keeps it at <volume>/<name>, the S3 driver at <bucket>/<name>, and every
# copy here (rsync, rclone) keeps that relative path. So a transfer is a directory copy and needs no key translation; the database rows travel
# with the database (replication). The VM runs the local driver; WHITE runs STORAGE_DRIVER=s3 (the Garage bucket `bridge-uploads` is the home's
# primary storage, its volume is only the pre-S3 leftovers — 12 files against 19 objects when this was found). So for white the «source» of to-vm and the
# «destination» of to-white is the BUCKET: bucket-copy.sh (run on white over ssh) stages the bucket into a directory on white / pushes a directory into it.
# The driver is read from white's bridge.env (WHITE_DRIVER=auto); if it cannot be read the command refuses rather than guess.
#
# What it will not do: delete anything at the destination (a merge with --ignore-existing: a file that is already there is never overwritten — a
# name is a random uuid, so the same name is the same bytes), or copy more than MAX_MB (default 2000) without MAX_MB being raised. It checks the result: every
# file of the source must be at the destination with the same size, or it exits 1 and says which.
# The bytes go through this workstation (ssh to both ends). Only the files that are missing at the destination (by name and size) are sent, so a copy after a pre-seed moves only what is new; a connection that cannot be made (ssh exit 255) is tried 3 times, 10 s apart (UPLOADS_RETRY_SLEEP) — everything here is a merge, so repeating is safe. Files are tar'd with numeric owners, so the container user of the
# image owns them on the other side too.
#
# Environment: WHITE (pi@192.168.50.11), RED (pi@192.168.50.12), VM (bmazur@89.169.132.49), VM_SSH_OPTS («-i ~/.ssh/pipe_cloud_vm»),
#              WHITE_UPLOADS / VM_UPLOADS (default /var/lib/docker/volumes/bridge_bridge_uploads/_data), RED_VM_COPY (default /srv/uploads-mirror-vm),
#              RED_HOME_COPY (default /srv/uploads-mirror), MAX_MB, WHITE_DRIVER (auto|s3|local), WHITE_ENV_FILE (white's bridge.env; default: the ssh user's ~/.pipe/bridge.env),
#              WHITE_STAGE (default /var/tmp/uploads-bucket-stage: where the bucket is staged on white; removed afterwards), BUCKET_COPY (path of bucket-copy.sh).
set -euo pipefail

WHITE="${WHITE:-pi@192.168.50.11}"
RED="${RED:-pi@192.168.50.12}"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
VOL=/var/lib/docker/volumes/bridge_bridge_uploads/_data
WHITE_UPLOADS="${WHITE_UPLOADS:-$VOL}"
VM_UPLOADS="${VM_UPLOADS:-$VOL}"
RED_VM_COPY="${RED_VM_COPY:-/srv/uploads-mirror-vm}"
RED_HOME_COPY="${RED_HOME_COPY:-/srv/uploads-mirror}"
MAX_MB="${MAX_MB:-2000}"
WHITE_DRIVER="${WHITE_DRIVER:-auto}"
WHITE_ENV_FILE="${WHITE_ENV_FILE:-}"
WHITE_STAGE="${WHITE_STAGE:-/var/tmp/uploads-bucket-stage}"
BUCKET_COPY="${BUCKET_COPY:-$(cd "$(dirname "$0")" && pwd)/bucket-copy.sh}"
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60)

say() { printf '%s\n' "$*"; }
die() { printf 'uploads-sync: %s\n' "$*" >&2; exit 1; }
# shellcheck disable=SC2086
host_ssh() { local h="$1"; shift; case "$h" in "$VM") ssh -n "${SSH_BASE[@]}" $VM_SSH_OPTS "$h" "$@";; *) ssh -n "${SSH_BASE[@]}" "$h" "$@";; esac; }
# shellcheck disable=SC2086
host_ssh_in() { local h="$1"; shift; case "$h" in "$VM") ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$h" "$@";; *) ssh "${SSH_BASE[@]}" "$h" "$@";; esac; }

# «name size» for every file under a directory, sorted — portable (no find -printf: the remote side is GNU, the tests are not)
LIST='cd "$D" 2>/dev/null && find . -type f | sed "s#^\./##" | LC_ALL=C sort | while IFS= read -r f; do printf "%s %s\n" "$f" "$(wc -c < "$f" | tr -d " ")"; done'
RETRY_SLEEP="${UPLOADS_RETRY_SLEEP:-10}"
# A connection that cannot be made (ssh exit 255: «timed out during banner exchange» was seen to the VM during a switch) is tried 3 times; every step here is a merge or a read,
# so doing it again is safe. A listing of an absent directory is an empty one.
list_of() { # <host> <dir>
  local i out rc=0
  for i in 1 2 3; do
    rc=0; out="$(host_ssh "$1" "sudo env D='$2' bash -c '$LIST'" 2>/dev/null)" || rc=$?
    [ "$rc" = 255 ] || break
    sleep "$RETRY_SLEEP"
  done
  printf '%s' "$out"
}

summary() { # <host> <dir> <label>
  local l n b
  l="$(list_of "$1" "$2")"
  if [ -z "$l" ]; then printf '%-28s %s\n' "$3" "no files (or no such directory)"; return; fi
  n="$(printf '%s\n' "$l" | wc -l | tr -d ' ')"; b="$(printf '%s\n' "$l" | awk '{s+=$NF} END {print s+0}')"
  printf '%-28s %s files, %s bytes\n' "$3" "$n" "$b"
}

# bucket-copy.sh runs on white (it needs docker, the key in white's bridge.env and root): the script travels on stdin, the arguments on the command line
bucket() { # <mode> [dir]
  host_ssh_in "$WHITE" "sudo env ${WHITE_ENV_FILE:+ENV_FILE='$WHITE_ENV_FILE'} bash -s -- $*" < "$BUCKET_COPY"
}
white_driver() {
  case "$WHITE_DRIVER" in
    s3|local) echo "$WHITE_DRIVER";;
    auto) bucket driver 2>/dev/null | tail -1 | grep -E '^(s3|local)$' || die "cannot tell white's STORAGE_DRIVER (bridge.env unreadable over ssh) — set WHITE_DRIVER=s3 or local";;
    *) die "WHITE_DRIVER must be auto, s3 or local";;
  esac
}
stage_clean() { host_ssh "$WHITE" "sudo rm -rf '$WHITE_STAGE'" >/dev/null 2>&1 || true; }

copy() { # <src host> <src dir> <dst host> <dst dir>
  local sh="$1" sd="$2" dh="$3" dd="$4" src dst missing todo bytes n i
  src="$(list_of "$sh" "$sd")"
  [ -n "$src" ] || die "nothing to copy: no files in $sd on $sh"
  dst="$(list_of "$dh" "$dd")"
  # only what is not already at the destination with the same size goes over the wire (the first copy, a pre-seed, does the bulk; the one at T-0 then moves what is new)
  todo="$(LC_ALL=C comm -23 <(printf '%s\n' "$src") <(printf '%s\n' "$dst"))"
  n="$(printf '%s\n' "$src" | wc -l | tr -d ' ')"
  if [ -z "$todo" ]; then
    say "all $n files are already at $dh:$dd with the same size — nothing to send"
  else
    bytes="$(printf '%s\n' "$todo" | awk '{s+=$NF} END {print s+0}')"
    if [ "$bytes" -gt $(( MAX_MB * 1024 * 1024 )) ]; then die "$(( bytes / 1024 / 1024 )) MB is more than MAX_MB=$MAX_MB — raise MAX_MB if that is right"; fi
    say "copying $(printf '%s\n' "$todo" | wc -l | tr -d ' ') of $n files ($bytes bytes) from $sh:$sd to $dh:$dd — merge, nothing is deleted or overwritten"
    # the stream: tar of the missing names on the source, staged on the destination, then rsync --ignore-existing into place (as root, ownership kept)
    for i in 1 2 3; do
      if printf '%s\n' "$todo" | sed 's/ [0-9][0-9]*$//' | host_ssh_in "$sh" "sudo tar -C '$sd' --numeric-owner -cf - -T -" \
        | host_ssh_in "$dh" "set -e; t=\$(sudo mktemp -d /var/tmp/uploads-sync.XXXXXX); trap 'sudo rm -rf \"\$t\"' EXIT; sudo tar -xf - -C \"\$t\" --numeric-owner; sudo mkdir -p '$dd'; sudo rsync -a --ignore-existing \"\$t\"/ '$dd'/"; then break; fi
      [ "$i" -lt 3 ] || die "the transfer failed 3 times — the destination only ever gains files, so it is safe to run again"
      say "transfer attempt $i failed — again in ${RETRY_SLEEP}s (a merge: safe to repeat)"; sleep "$RETRY_SLEEP"
    done
    dst="$(list_of "$dh" "$dd")"
  fi
  missing="$(LC_ALL=C comm -23 <(printf '%s\n' "$src") <(printf '%s\n' "$dst"))"
  if [ -n "$missing" ]; then
    printf 'uploads-sync: %s file(s) are missing at the destination or differ in size:\n' "$(printf '%s\n' "$missing" | wc -l | tr -d ' ')" >&2
    printf '%s\n' "$missing" | head -10 | sed 's/^/  /' >&2; exit 1
  fi
  say "verified: all $n source files are at the destination with the same size"
}

# landing-sync.sh reuses the helpers above: sourced with UPLOADS_SYNC_LIB=1 it only defines them
if [ -n "${UPLOADS_SYNC_LIB:-}" ]; then return 0 2>/dev/null || exit 0; fi

case "${1:-}" in
  status)
    drv="$(white_driver)"
    if [ "$drv" = s3 ]; then say "white: STORAGE_DRIVER=s3 — its files are in the bucket; the volume below is only what was there before S3 (to-vm / to-white go through the bucket)"; fi
    summary "$WHITE" "$WHITE_UPLOADS" "white (volume)"
    summary "$VM" "$VM_UPLOADS" "VM (volume)"
    summary "$RED" "$RED_HOME_COPY/current" "red: copy of white"
    summary "$RED" "$RED_VM_COPY/current" "red: copy of the VM"
    for d in "$RED_HOME_COPY" "$RED_VM_COPY"; do
      t="$(host_ssh "$RED" "sudo cat '$d/last-success' 2>/dev/null" || true)"
      if [ -n "$t" ]; then printf '%-28s %s\n' "  $(basename "$d") last copy" "$(( ( $(date +%s) - t ) / 3600 )) h ago"; fi
    done;;
  to-vm)
    drv="$(white_driver)"   # (a failure here must stop the script: inside `if [ "$(…)" … ]` it would silently read as «not s3»)
    if [ "$drv" = s3 ]; then
      say "white keeps its files in the bucket: staging it on white first ($WHITE_STAGE)"
      stage_clean; trap stage_clean EXIT
      bucket pull "$WHITE_STAGE" || die "could not stage the bucket on white"
      copy "$WHITE" "$WHITE_STAGE" "$VM" "$VM_UPLOADS"
    else
      copy "$WHITE" "$WHITE_UPLOADS" "$VM" "$VM_UPLOADS"
    fi;;
  to-white)
    drv="$(white_driver)"
    if [ "$drv" = s3 ]; then
      say "white keeps its files in the bucket: the VM's files go to a staging directory on white, then into the bucket ($WHITE_STAGE)"
      stage_clean; trap stage_clean EXIT
      copy "$VM" "$VM_UPLOADS" "$WHITE" "$WHITE_STAGE"
      bucket push "$WHITE_STAGE" || die "could not put the VM's files into the bucket — nothing was deleted, safe to run again"
    else
      copy "$VM" "$VM_UPLOADS" "$WHITE" "$WHITE_UPLOADS"
    fi;;
  from-vm)
    copy "$VM" "$VM_UPLOADS" "$RED" "$RED_VM_COPY/current"
    host_ssh "$RED" "date +%s | sudo tee '$RED_VM_COPY/last-success' >/dev/null"
    say "red's copy of the VM's files is stamped now";;
  *) sed -n '3,11p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
