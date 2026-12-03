#!/usr/bin/env bash
#
# Builds the TEST replica of the VM's `bridge-pg` on THIS node (red) and starts it. Run on red as the board user, after bridge-pg.sh replication on the VM, with the tunnel up
# (wg-link.sh) and REPLICATION_PASSWORD in ~/.pipe/vmstandby.env (cloud-pg.sh replica puts it there over an ssh pipe, unprinted):
#
#   ./vm-standby.sh
#
# pg_basebackup over the tunnel (host network, so it uses red's wg0 directly) into the volume `vmstandby_pgdata`: -R writes standby.signal and primary_conninfo, -X stream carries the WAL,
# -S uses the slot `standby_red_vm` made on the VM. Then the stack `bridgevm` is deployed. Refuses a volume that already holds a database (remove the stack and the volume to rebuild),
# and refuses to start when the VM's database port does not answer over the tunnel — the base backup would only fail later and half-way.
# Environment (tests): ENV_FILE, PRIMARY (10.77.0.1), PRIMARY_PORT (5433), SLOT (standby_red_vm), IMAGE (postgres:16-alpine).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${ENV_FILE:-$HOME/.pipe/vmstandby.env}"
VOLUME=vmstandby_pgdata
PRIMARY="${PRIMARY:-10.77.0.1}"
PRIMARY_PORT="${PRIMARY_PORT:-5433}"
SLOT="${SLOT:-standby_red_vm}"
IMAGE="${IMAGE:-postgres:16-alpine}"

[ -f "$ENV_FILE" ] || { echo "no $ENV_FILE — run cloud-pg.sh replica from the workstation (it puts REPLICATION_PASSWORD there)" >&2; exit 1; }
pw="$(sed -n 's/^REPLICATION_PASSWORD=//p' "$ENV_FILE" | head -1)"
[ -n "$pw" ] || { echo "REPLICATION_PASSWORD is missing in $ENV_FILE" >&2; exit 1; }

# the database port, over the tunnel only: a closed port or a down tunnel stops here with a clear reason
docker run --rm --network host "$IMAGE" pg_isready -h "$PRIMARY" -p "$PRIMARY_PORT" -t 10 >/dev/null 2>&1 \
  || { echo "the VM's bridge-pg does not answer on $PRIMARY:$PRIMARY_PORT — is the tunnel up (wg-link.sh status) and bridge-pg running?" >&2; exit 1; }

if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
  if docker run --rm -v "$VOLUME":/d alpine sh -c '[ -n "$(ls -A /d)" ]'; then
    echo "volume $VOLUME already holds data — not touching it (docker stack rm bridgevm; docker volume rm $VOLUME to rebuild)" >&2
    exit 1
  fi
else
  docker volume create "$VOLUME" >/dev/null
fi
docker run --rm -v "$VOLUME":/d alpine sh -c 'chown 70:70 /d && chmod 700 /d'

echo "taking the base backup from $PRIMARY:$PRIMARY_PORT over the tunnel…"
# the password reaches pg_basebackup through the environment (docker's `-e NAME` passes it on from here), never as an argument that `ps` would show
PGPASSWORD="$pw" docker run --rm --user postgres --network host -e PGPASSWORD -v "$VOLUME":/var/lib/postgresql/data "$IMAGE" \
  pg_basebackup -h "$PRIMARY" -p "$PRIMARY_PORT" -U replicator -D /var/lib/postgresql/data -R -X stream -S "$SLOT" -P -c fast

docker stack deploy -c "$HERE/vm-standby.yml" bridgevm
echo "deployed; check with: infra/bridge-cloud/cloud-pg.sh status (from the workstation)"
