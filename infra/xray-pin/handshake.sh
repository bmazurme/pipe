#!/usr/bin/env bash
#
# A real Reality + Vision handshake between the pinned Xray (the client, configured by bridge's own buildXrayConfig) and a server of any version, over a
# throwaway docker network (S9). `xray run -test` (scripts/xray-config-check.mjs) proves a config PARSES; this proves the tunnel carries traffic —
# worth running by hand before merging a bump of the pin, against the server version(s) the VPN servers actually run:
#
#   bash infra/xray-pin/handshake.sh                       # server = the pinned image too
#   bash infra/xray-pin/handshake.sh ghcr.io/xtls/xray-core:26.3.27   # an older server
#
# Needs docker, node >= 22.18 and outbound internet (the server fetches a real TLS site for the Reality handshake and the client reaches gstatic.com
# through the tunnel). Exit 0 when the request through the tunnel returned 204.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE/../.."
PIN="$(grep -h -m1 -oE 'ghcr\.io/xtls/xray-core:[^ ]+@sha256:[0-9a-f]{64}' "$ROOT/worker/Dockerfile")"
SERVER="${1:-$PIN}"
T="$(mktemp -d)"
chmod 755 "$T" # the Xray image runs as an unprivileged user, which must be able to read what is mounted
trap 'docker rm -f s9server s9client > /dev/null 2>&1; docker network rm s9net > /dev/null 2>&1; rm -rf "$T"' EXIT

keys="$(docker run --rm "$SERVER" x25519 2>&1)"
priv="$(printf '%s\n' "$keys" | sed -n 's/^PrivateKey: *//p' | head -1)"
pub="$(printf '%s\n' "$keys" | sed -n 's/^Password (PublicKey): *//p; s/^PublicKey: *//p' | head -1)"
[ -n "$priv" ] && [ -n "$pub" ] || { echo "could not read the x25519 keys from $SERVER"; exit 2; }

cat > "$T/gen.mjs" <<'JS'
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [, , root, dir, pub, priv] = process.argv;
const { parseVless, buildXrayConfig } = await import(pathToFileURL(`${root}/bridge/apps/backend/src/tunnel/xray-config.ts`).href);
const id = '11111111-2222-3333-4444-555555555555';
const link = `vless://${id}@s9server:443?security=reality&encryption=none&pbk=${pub}&fp=chrome&sni=www.samsung.com&sid=ab12&type=tcp&flow=xtls-rprx-vision#n`;
writeFileSync(`${dir}/client.json`, JSON.stringify(buildXrayConfig(parseVless(link), 18081)));
writeFileSync(`${dir}/server.json`, JSON.stringify({
  log: { loglevel: 'warning' },
  inbounds: [{ port: 443, protocol: 'vless', settings: { clients: [{ id, flow: 'xtls-rprx-vision' }], decryption: 'none' },
    streamSettings: { network: 'tcp', security: 'reality', realitySettings: { dest: 'www.samsung.com:443', serverNames: ['www.samsung.com'], privateKey: priv, shortIds: ['ab12'] } } }],
  outbounds: [{ protocol: 'freedom' }],
}));
JS
node --no-warnings "$T/gen.mjs" "$(cd "$ROOT" && pwd)" "$T" "$pub" "$priv" || exit 2
chmod 644 "$T/client.json" "$T/server.json"

docker network create s9net > /dev/null
docker run -d --name s9server --network s9net -v "$T/server.json:/c.json:ro" "$SERVER" run -c /c.json > /dev/null
docker run -d --name s9client --network s9net -v "$T/client.json:/c.json:ro" "$PIN" run -c /c.json > /dev/null
sleep 4
code="$(docker run --rm --network container:s9client curlimages/curl -s -m 25 -o /dev/null -w '%{http_code}' -x http://127.0.0.1:18081 https://www.gstatic.com/generate_204)"
echo "server: $SERVER"
echo "client: $PIN"
echo "request through the tunnel: HTTP $code"
if [ "$code" = 204 ]; then echo ok; exit 0; fi
echo "--- client"; docker logs s9client 2>&1 | tail -5; echo "--- server"; docker logs s9server 2>&1 | tail -5
exit 1
