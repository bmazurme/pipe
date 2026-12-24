#!/usr/bin/env bash
#
# The plans and decision documents that are NOT in git (the owner keeps them out of the public repository: DEVELOPMENT-PLAN.md, VECTOR-PLAN.md,
# DECISIONS.md, …) and the assistant's memory notes exist on one workstation disk only. This puts an encrypted copy on the NAS, so a dead disk does not
# take the owner's decisions with it (standing requirement 4: nothing that exists only on one disk).
#
#   infra/nas/push-plans.sh              collect → tar → age → copy to the NAS → check the copy → drop old copies
#   infra/nas/push-plans.sh --dry-run    only list what would go (no network, nothing written)
#
# What goes: every untracked `*.md` of the working tree (`git ls-files --others --exclude-standard`), and the memory directory when it exists.
# What never goes: `.worker-state`/`.yc-worker`, key and env files, anything git tracks (git already has it). The archive is encrypted to the
# owner's age PUBLIC key, so the NAS holds ciphertext only (same rule as every other copy there); restore: `age -d -i <your key> file.age | tar xz`.
# This is the one place a workstation PUSHES to the NAS (the rest of infra/nas pulls): the source is a laptop with no sshd, and the NAS root key is
# already what installs the pull container.
#
# Environment: AGE_RECIPIENT (required unless --dry-run; the public key `age1…` of the backups), NAS_HOST (192.168.50.216), NAS_USER (sshd, the WD
# firmware's name for root), NAS_KEY (~/.ssh/nas_ed25519), NAS_DIR (/mnt/HD/HD_a2/Nas_Prog/pipe-plans), KEEP (14 copies), MEMORY_DIR
# (~/.claude/projects/-Users-<you>-Documents-GitHub-pipe/memory, only when it exists), REPO (the repository root, default: this script's).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="${REPO:-$(cd "$HERE/../.." && pwd)}"
NAS_HOST="${NAS_HOST:-192.168.50.216}"
NAS_USER="${NAS_USER:-sshd}"
NAS_KEY="${NAS_KEY:-$HOME/.ssh/nas_ed25519}"
NAS_DIR="${NAS_DIR:-/mnt/HD/HD_a2/Nas_Prog/pipe-plans}"
KEEP="${KEEP:-14}"
MEMORY_DIR="${MEMORY_DIR-$HOME/.claude/projects/$(printf '%s' "$REPO" | tr '/' '-')/memory}"
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

# --- what goes
( cd "$REPO" && git ls-files --others --exclude-standard -- '*.md' ) | sort > "$WORK/files"
[ -s "$WORK/files" ] || [ -d "$MEMORY_DIR" ] || { echo "nothing to back up: no untracked *.md and no memory directory" >&2; exit 1; }
echo "from $REPO:"; sed 's/^/  /' "$WORK/files"
if [ -d "$MEMORY_DIR" ]; then echo "memory notes: $(ls "$MEMORY_DIR" | wc -l | tr -d ' ') files from $MEMORY_DIR"; fi
[ "$DRY" = 0 ] || { echo "dry run: nothing written"; exit 0; }

[ -n "${AGE_RECIPIENT:-}" ] || { echo "AGE_RECIPIENT is required (the public key age1… that the backups are encrypted to)" >&2; exit 1; }
case "$AGE_RECIPIENT" in age1*) ;; *) echo "AGE_RECIPIENT must be a public key (age1…), never a private one" >&2; exit 1 ;; esac

# --- pack and encrypt
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="plans-$STAMP.tar.gz.age"
mkdir -p "$WORK/stage"
[ ! -s "$WORK/files" ] || ( cd "$REPO" && tar cf - -T "$WORK/files" ) | ( cd "$WORK/stage" && tar xf - )
[ ! -d "$MEMORY_DIR" ] || { mkdir -p "$WORK/stage/_memory"; cp -p "$MEMORY_DIR"/* "$WORK/stage/_memory/"; }
tar czf - -C "$WORK/stage" . | age -r "$AGE_RECIPIENT" -o "$WORK/$NAME"
SIZE="$(wc -c < "$WORK/$NAME" | tr -d ' ')"
LOCAL_SUM="$( (md5sum "$WORK/$NAME" 2> /dev/null || md5 -r "$WORK/$NAME") | cut -d' ' -f1)"

# --- copy and check
nas() { ssh -i "$NAS_KEY" -o IdentitiesOnly=yes -o PasswordAuthentication=no -o BatchMode=yes -o ConnectTimeout=15 "$NAS_USER@$NAS_HOST" "$@"; }
nas "mkdir -p '$NAS_DIR' && chmod 700 '$NAS_DIR'"
nas "cat > '$NAS_DIR/$NAME.part'" < "$WORK/$NAME"
REMOTE="$(nas "md5sum '$NAS_DIR/$NAME.part' | cut -d' ' -f1; wc -c < '$NAS_DIR/$NAME.part'" | tr -d ' \r' | paste -sd' ' -)"
if [ "$REMOTE" != "$LOCAL_SUM $SIZE" ]; then
  nas "rm -f '$NAS_DIR/$NAME.part'" || true
  echo "the copy on the NAS does not match (local: $LOCAL_SUM $SIZE, NAS: $REMOTE) — removed, nothing kept" >&2
  exit 1
fi
nas "mv '$NAS_DIR/$NAME.part' '$NAS_DIR/$NAME'"
# keep the newest KEEP copies; only files of this script's own name are ever removed
nas "cd '$NAS_DIR' && ls -1t plans-*.tar.gz.age 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r f; do rm -f \"\$f\"; done; ls -1 plans-*.tar.gz.age | wc -l" | sed 's/^/copies kept on the NAS: /'
echo "ok: $NAS_DIR/$NAME ($SIZE bytes, md5 $LOCAL_SUM)"
