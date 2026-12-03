#!/usr/bin/env bash
#
# Gives places its file storage in the Garage cluster (infra/garage): five buckets, one key. Run ON white (the board that holds the key files), as the board user with sudo:
#
#   ./places-garage.sh            # idempotent: creates what is missing, changes nothing that exists
#
# The app (the places repository) hard-codes five bucket names — main, tmp, covers, slides, avatars — and creates none of them. Garage's bucket names are one namespace for the whole
# cluster, so the real buckets are called places-main … places-avatars and the key `places-key` has the short names as LOCAL aliases: only that key sees `covers`, and nothing
# else in the cluster can be mistaken for it. The key (id + secret) is written to /etc/garage/keys/places.env (root, mode 600), like the keys of the bridge buckets, and never printed.
set -euo pipefail
BUCKETS=(main tmp covers slides avatars)
KEY=places-key
KEYFILE=/etc/garage/keys/places.env
ENDPOINT_HOST="${S3_HOST:-192.168.50.10}"

# the cluster's connection log goes to stderr; only the answer is wanted
g() { docker exec garage /garage "$@" 2>/dev/null || true; }

docker exec garage /garage status >/dev/null 2>&1 || { echo "the garage container is not reachable on this board — run this on white" >&2; exit 1; }
echo "== buckets"
for b in "${BUCKETS[@]}"; do
  if g bucket info "places-$b" | grep -q "^Bucket:"; then echo "places-$b: exists"; else g bucket create "places-$b" >/dev/null; echo "places-$b: created"; fi
done

echo "== key"
if sudo test -s "$KEYFILE"; then
  echo "$KEY: the key file exists, left alone"
else
  out="$(docker exec garage /garage key create "$KEY" 2>/dev/null)" || { echo "could not create the key (does $KEY already exist without a key file? see: garage key list)" >&2; exit 1; }
  id="$(printf '%s\n' "$out" | awk '/Key ID/{print $3}')"
  secret="$(printf '%s\n' "$out" | awk '/Secret key/{print $3}')"
  [ -n "$id" ] && [ -n "$secret" ] || { echo "could not read the new key" >&2; exit 1; }
  sudo install -d -m 700 "$(dirname "$KEYFILE")"
  ( umask 077; printf 'S3_ENDPOINT=http://%s:3900\nS3_REGION=garage\nS3_ACCESS_KEY_ID=%s\nS3_SECRET_ACCESS_KEY=%s\n' "$ENDPOINT_HOST" "$id" "$secret" | sudo tee "$KEYFILE" >/dev/null )
  sudo chmod 600 "$KEYFILE"
  echo "$KEY: created, written to $KEYFILE (not shown)"
fi

echo "== permissions and local aliases"
for b in "${BUCKETS[@]}"; do
  g bucket allow "places-$b" --read --write --owner --key "$KEY" >/dev/null
  # `key info` lists «permissions  id  global aliases  local aliases» per bucket
  if g key info "$KEY" | grep -Eq "places-$b[[:space:]]+$b[[:space:]]*\$"; then echo "$b: the local alias exists"; else
    docker exec garage /garage bucket alias --local "$KEY" "places-$b" "$b" >/dev/null 2>&1 && echo "$b: local alias added" || { echo "$b: could not add the local alias" >&2; exit 1; }
  fi
done
echo "done. Next: ./deploy-places.sh init"
