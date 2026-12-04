#!/usr/bin/env bash
#
# The promo landing page between the sites, from a workstation. The page is a volume (`bridge_landing_site`): releases/<name>/ (one directory per published version) and `current`, a symlink
# to the live one. Home Caddy serves white's volume at LANDING_HOST (proto450…); that name stays at home on a switch (flip.sh moves only bridge / api.bridge), so what the VM writes into
# ITS volume while it leads reaches the public page only when it is copied back. The VM's backend also rebuilds `current` from the database + the file store when it starts
# (PromoLandingService.ensureCurrent), but only from releases that were published through the database — copying the volume keeps the whole picture the same on both sides.
#
#   landing-sync.sh status      # releases and the live one at white and at the VM — nothing is changed
#   landing-sync.sh to-vm       # white → the VM. Pre-seed any time before the switch; switch-to-vm.sh runs it again at T-0
#   landing-sync.sh to-white    # the VM → white. The way back (switch-to-pi.sh): what was published while the VM led becomes the page the world sees
#
# A merge, like uploads-sync.sh: releases are added (a name is a timestamp + hash, so the same name is the same files), none is overwritten or deleted — the previous live release stays
# in releases/ and the line says its name, so going back is `ln -sfn releases/<it> current`. Then `current` at the destination is pointed at the source's live release (an atomic
# rename of a new link). It REFUSES: when the source has no `current` (or it points nowhere), and when the destination's live release is not among the source's releases — the destination was
# published to since the last sync, and the copy would replace that page (FORCE=1 to do it anyway). Every file of the source must be at the destination with the same size, or exit 1.
#
# Environment: the same ssh settings as uploads-sync.sh (WHITE, VM, VM_SSH_OPTS), WHITE_LANDING / VM_LANDING (default /var/lib/docker/volumes/bridge_landing_site/_data), MAX_MB, FORCE.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
UPLOADS_SYNC_LIB=1 . "$HERE/uploads-sync.sh"
VOL=/var/lib/docker/volumes/bridge_landing_site/_data
WHITE_LANDING="${WHITE_LANDING:-$VOL}"
VM_LANDING="${VM_LANDING:-$VOL}"
die() { printf 'landing-sync: %s\n' "$*" >&2; exit 1; }

live_of() { # <host> <dir> — the target of `current` ("" when there is none)
  host_ssh "$1" "sudo readlink '$2/current' 2>/dev/null" 2>/dev/null || true; }
releases_of() { # <host> <dir>
  host_ssh "$1" "sudo ls -1 '$2/releases' 2>/dev/null" 2>/dev/null | LC_ALL=C sort || true; }
status_of() { # <host> <dir> <label>
  local live n; live="$(live_of "$1" "$2")"; n="$(releases_of "$1" "$2" | grep -c . || true)"
  printf '%-14s %s release(s); live: %s\n' "$3" "$n" "${live:-none}"
}

sync_landing() { # <src host> <src dir> <dst host> <dst dir>
  local sh="$1" sd="$2" dh="$3" dd="$4" slive dlive name prev
  slive="$(live_of "$sh" "$sd")"
  case "$slive" in releases/?*) ;; *) die "$sh:$sd has no live page (current is '${slive:-missing}') — nothing to copy; publish one first";; esac
  name="${slive#releases/}"
  case "$name" in */*|.|..) die "the live release '$slive' is not a plain releases/<name>";; esac
  host_ssh "$sh" "sudo test -n \"\$(sudo ls -A '$sd/releases/$name' 2>/dev/null)\"" || die "the live release $name at $sh is missing or empty"
  dlive="$(live_of "$dh" "$dd")"
  if [ -n "$dlive" ] && [ "$dlive" != "$slive" ] && [ -z "${FORCE:-}" ]; then
    host_ssh "$sh" "sudo test -d '$sd/${dlive}'" 2>/dev/null \
      || die "the live page at $dh ($dlive) is not among the releases of $sh — it was published at $dh since the last copy, and this would replace it. Copy that way first, or FORCE=1"
  fi
  copy "$sh" "$sd" "$dh" "$dd"
  prev="${dlive:-none}"
  if [ "$dlive" = "$slive" ]; then
    say "the live page is already $name at $dh — unchanged"
  else
    host_ssh "$dh" "sudo python3 -c 'import os,sys; d=sys.argv[1]; t=sys.argv[2]; tmp=d+\"/.current.new\"; os.path.lexists(tmp) and os.remove(tmp); os.symlink(t,tmp); os.replace(tmp,d+\"/current\")' '$dd' '$slive'" \
      || die "could not point $dh:$dd/current at $slive (the releases were copied)"
  fi
  [ "$(live_of "$dh" "$dd")" = "$slive" ] || die "after the copy $dh's current is not $slive"
  host_ssh "$dh" "sudo test -n \"\$(sudo ls -A '$dd/releases/$name' 2>/dev/null)\"" || die "the live release is empty at $dh"
  say "live page at $dh: $name (before: $prev — still in releases/, go back with: ln -sfn $prev current)"
}

case "${1:-}" in
  status)
    status_of "$WHITE" "$WHITE_LANDING" "white"
    status_of "$VM" "$VM_LANDING" "VM";;
  to-vm) sync_landing "$WHITE" "$WHITE_LANDING" "$VM" "$VM_LANDING";;
  to-white) sync_landing "$VM" "$VM_LANDING" "$WHITE" "$WHITE_LANDING";;
  *) sed -n '3,16p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
