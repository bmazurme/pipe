# infra/diskguard — the disk does not fill up on its own

On 2026-12-22 the cloud VM's root disk was 96 % full (28 of 29 GB): 128 Docker images, 11 GB of them unused, because every release
pulls new `:stable` images and nothing ever removed the old ones. The Dashboard tile «Облако (VM)» said «Диск заполнен» — and
that was all it could do. `disk-guard.sh` does the cleaning, by itself, before the tile has to say it.

Runs hourly (`pipe-diskguard.timer`); works on the VM and on any board.

| Disk used | What it does |
|---|---|
| < 80 % (`WARN_PCT`) | nothing, silent |
| ≥ 80 % | tier 1: unused Docker images older than 48 h (`KEEP_IMAGE_HOURS`), Docker build cache older than that, the journal down to 300 MB (`JOURNAL_MAX`), the apt cache |
| still ≥ 90 % (`CRIT_PCT`) | tier 2: the same with images older than 6 h (`KEEP_IMAGE_HOURS_TIGHT`); a short message says it went from X % to Y % (with «ЧТО СДЕЛАТЬ: ничего») |
| still ≥ 80 % after that | a message with the exact commands to find what is big and what to do next; repeated every 6 h (`REPEAT_HOURS`) while it lasts |
| back under 80 % | one «✅ снова в норме», after a problem message |

**What it never touches:** Docker volumes (that is the data), containers, any image a container — even a stopped one — still uses
(`docker image prune -a` itself refuses those), the swap file, backups, application files. Everything it removes can be re-created:
an image is pulled again from the registry when a release needs it, so a rollback to a digest older than 48 h costs one pull. A
failed step never fails the run; the next hour tries again. Routine cleaning is silent (it goes to the journal) — a message means it
was needed at tier 2 or was not enough.

**Pool / fallback (standing requirements):** several independent ways to free space (images, build cache, journal, apt) — one failing
does not stop the others, and the message channel is a pool too: `ALERT_CMD` (Telegram through `infra/notify`, which itself has two
ways out), and, whatever happens, the Dashboard tile and the journal. Nothing in it is tied to one host: the same script and timer go
on the VM, on a board, or on a new machine after a move.

```bash
scp -r infra/diskguard USER@HOST:/tmp/ && ssh -t USER@HOST 'sudo bash /tmp/diskguard/install.sh --dry-run'   # look first
scp -r infra/diskguard USER@HOST:/tmp/ && ssh -t USER@HOST 'sudo bash /tmp/diskguard/install.sh'             # install (idempotent)
sudo DRY_RUN=1 /usr/local/lib/pipe-diskguard/disk-guard.sh                                                     # what it would do right now
sudo journalctl -u pipe-diskguard.service -n 30                                                                # what it did
bash infra/diskguard/test.sh                                                                                   # tests, nothing is touched
```

Settings in `/etc/pipe-diskguard.env` (mode 600, created by the installer, never overwritten): `WARN_PCT`, `CRIT_PCT`,
`KEEP_IMAGE_HOURS`, `KEEP_IMAGE_HOURS_TIGHT`, `JOURNAL_MAX`, `REPEAT_HOURS`, `ALERT_CMD` (the installer fills in
`/usr/local/bin/notify-telegram` when it is already on the machine; with the quiet hours of `infra/notify` the message then waits for
the morning).

If it keeps reaching tier 2, the disk is too small for the stack (the VM's 29 GB holds ~15 GB of live images and volumes): grow the
disk at the provider and the file system (`growpart`, `resize2fs`) rather than shortening the retention further.
