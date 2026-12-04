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
# with the database (replication). Both sites run the local driver today (STORAGE_DRIVER=local; the Garage bucket `bridge-uploads` is a mirror).
#
# What it will not do: delete anything at the destination (a merge with --ignore-existing: a file that is already there is never overwritten — a
# name is a random uuid, so the same name is the same bytes), or copy more than MAX_MB (default 2000) without MAX_MB being raised. It checks the result: every
# file of the source must be at the destination with the same size, or it exits 1 and says which.
# The bytes go through this workstation (ssh to both ends; one attempt each, never retried). Files are tar'd with numeric owners, so the container user of the
# image owns them on the other side too.
#
# Environment: WHITE (pi@192.168.50.11), RED (pi@192.168.50.12), VM (bmazur@89.169.132.49), VM_SSH_OPTS («-i ~/.ssh/pipe_cloud_vm»),
#              WHITE_UPLOADS / VM_UPLOADS (default /var/lib/docker/volumes/bridge_bridge_uploads/_data), RED_VM_COPY (default /srv/uploads-mirror-vm),
#              RED_HOME_COPY (default /srv/uploads-mirror), MAX_MB.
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
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60)

say() { printf '%s\n' "$*"; }
die() { printf 'uploads-sync: %s\n' "$*" >&2; exit 1; }
# shellcheck disable=SC2086
host_ssh() { local h="$1"; shift; case "$h" in "$VM") ssh -n "${SSH_BASE[@]}" $VM_SSH_OPTS "$h" "$@";; *) ssh -n "${SSH_BASE[@]}" "$h" "$@";; esac; }
# shellcheck disable=SC2086
host_ssh_in() { local h="$1"; shift; case "$h" in "$VM") ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$h" "$@";; *) ssh "${SSH_BASE[@]}" "$h" "$@";; esac; }

# «name size» for every file under a directory, sorted — portable (no find -printf: the remote side is GNU, the tests are not)
LIST='cd "$D" 2>/dev/null && find . -type f | sed "s#^\./##" | LC_ALL=C sort | while IFS= read -r f; do printf "%s %s\n" "$f" "$(wc -c < "$f" | tr -d " ")"; done'
list_of() { # <host> <dir> — the listing; an absent directory is an empty one
  host_ssh "$1" "sudo env D='$2' bash -c '$LIST'" 2>/dev/null || true; }

summary() { # <host> <dir> <label>
  local l n b
  l="$(list_of "$1" "$2")"
  if [ -z "$l" ]; then printf '%-28s %s\n' "$3" "no files (or no such directory)"; return; fi
  n="$(printf '%s\n' "$l" | wc -l | tr -d ' ')"; b="$(printf '%s\n' "$l" | awk '{s+=$NF} END {print s+0}')"
  printf '%-28s %s files, %s bytes\n' "$3" "$n" "$b"
}

copy() { # <src host> <src dir> <dst host> <dst dir>
  local sh="$1" sd="$2" dh="$3" dd="$4" src dst missing bytes
  src="$(list_of "$sh" "$sd")"
  [ -n "$src" ] || die "nothing to copy: no files in $sd on $sh"
  bytes="$(printf '%s\n' "$src" | awk '{s+=$NF} END {print s+0}')"
  if [ "$bytes" -gt $(( MAX_MB * 1024 * 1024 )) ]; then die "$(( bytes / 1024 / 1024 )) MB is more than MAX_MB=$MAX_MB — raise MAX_MB if that is right"; fi
  say "copying $(printf '%s\n' "$src" | wc -l | tr -d ' ') files ($bytes bytes) from $sh:$sd to $dh:$dd — merge, nothing is deleted or overwritten"
  # the stream: tar on the source, staged on the destination, then rsync --ignore-existing into place (as root, ownership kept)
  host_ssh "$sh" "sudo tar -C '$sd' --numeric-owner -cf - ." \
    | host_ssh_in "$dh" "set -e; t=\$(sudo mktemp -d /var/tmp/uploads-sync.XXXXXX); trap 'sudo rm -rf \"\$t\"' EXIT; sudo tar -xf - -C \"\$t\" --numeric-owner; sudo mkdir -p '$dd'; sudo rsync -a --ignore-existing \"\$t\"/ '$dd'/" \
    || die "the transfer failed — the destination only ever gains files, so it is safe to run again"
  dst="$(list_of "$dh" "$dd")"
  missing="$(LC_ALL=C comm -23 <(printf '%s\n' "$src") <(printf '%s\n' "$dst"))"
  if [ -n "$missing" ]; then
    printf 'uploads-sync: %s file(s) are missing at the destination or differ in size:\n' "$(printf '%s\n' "$missing" | wc -l | tr -d ' ')" >&2
    printf '%s\n' "$missing" | head -10 | sed 's/^/  /' >&2; exit 1
  fi
  say "verified: all $(printf '%s\n' "$src" | wc -l | tr -d ' ') source files are at the destination with the same size"
}

case "${1:-}" in
  status)
    summary "$WHITE" "$WHITE_UPLOADS" "white (volume)"
    summary "$VM" "$VM_UPLOADS" "VM (volume)"
    summary "$RED" "$RED_HOME_COPY/current" "red: copy of white"
    summary "$RED" "$RED_VM_COPY/current" "red: copy of the VM"
    for d in "$RED_HOME_COPY" "$RED_VM_COPY"; do
      t="$(host_ssh "$RED" "sudo cat '$d/last-success' 2>/dev/null" || true)"
      if [ -n "$t" ]; then printf '%-28s %s\n' "  $(basename "$d") last copy" "$(( ( $(date +%s) - t ) / 3600 )) h ago"; fi
    done;;
  to-vm) copy "$WHITE" "$WHITE_UPLOADS" "$VM" "$VM_UPLOADS";;
  to-white) copy "$VM" "$VM_UPLOADS" "$WHITE" "$WHITE_UPLOADS";;
  from-vm)
    copy "$VM" "$VM_UPLOADS" "$RED" "$RED_VM_COPY/current"
    host_ssh "$RED" "date +%s | sudo tee '$RED_VM_COPY/last-success' >/dev/null"
    say "red's copy of the VM's files is stamped now";;
  *) sed -n '3,11p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
