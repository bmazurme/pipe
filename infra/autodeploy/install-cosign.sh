#!/usr/bin/env bash
#
# Puts cosign on the board (run as root; install.sh calls it): the tool autodeploy.sh verifies the signatures of the images with (S9).
# The version is the one .github/workflows/publish-images.yml signs with (sigstore/cosign-installer v4.1.4 → cosign v3.1.5) and the binary is checked
# against a checksum written down here — a download that is not exactly that file is refused. Bump both lines together with the installer in the workflow;
# the checksums are in https://github.com/sigstore/cosign/releases/download/<version>/cosign_checksums.txt.
set -euo pipefail

VERSION=v3.1.5
SHA256_arm64=516893301e9ec0f2594edfcf8f943ec3b3ba96f3aad2b507eff2b71e644e5fca
SHA256_amd64=912502def4baf810eaf36b210a4f51e1da214f9f6d664e2a9a2154cfc67ee0d6
SHA256_arm=08ac78271c2429db7d428153908c6d4fda2dde1b6cf800be46c635daead22a33
DEST="${COSIGN_DEST:-/usr/local/bin/cosign}"

case "$(uname -m)" in
  aarch64|arm64) arch=arm64; want="$SHA256_arm64";;
  x86_64|amd64) arch=amd64; want="$SHA256_amd64";;
  armv7l|armv6l) arch=arm; want="$SHA256_arm";;
  *) echo "no pinned cosign for $(uname -m)" >&2; exit 1;;
esac

if [ -x "$DEST" ] && "$DEST" version 2>/dev/null | grep -q "GitVersion:[[:space:]]*$VERSION"; then
  echo "cosign $VERSION is already at $DEST"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --max-time 120 "https://github.com/sigstore/cosign/releases/download/$VERSION/cosign-linux-$arch" -o "$tmp/cosign"
echo "$want  $tmp/cosign" | sha256sum -c - >/dev/null || { echo "cosign $VERSION for $arch does not match the pinned checksum — not installed" >&2; exit 1; }
install -m 755 "$tmp/cosign" "$DEST"
echo "installed cosign $VERSION ($arch) at $DEST"
