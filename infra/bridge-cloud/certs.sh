#!/usr/bin/env bash
#
# Real TLS certificates for the bridge names on the cloud VM (CLOUD-FIRST-PLAN D5, Stage 6 item 2): bridge.ntlstl.dev and api.bridge.ntlstl.dev, ONE certificate with both names,
# issued by Let's Encrypt with the DNS-01 challenge — the only way before the DNS switch, because port 80 of the VM is not what the names point at yet.
#
#   certs.sh issue [--dry-run]   # on white (where REG.API answers): certbot + infra/dns/acme-hook.sh writes the challenge TXT records, waits for both reg.ru name servers, removes them.
#                                # --dry-run uses Let's Encrypt STAGING and saves nothing: it proves the whole chain without spending the real limits
#   certs.sh push                # white → VM through this machine (ssh to both, the key never touches a disk here), then the VM's nginx vhosts for the two names are pointed at it
#   certs.sh status              # expiry on white and on the VM (days left); exit 1 under 21 days on either
#
# Why white issues and the VM only receives: REG.API accepts only the home address, and the account password must not be copied to the cloud VM. So the VM holds a COPY of a certificate
# (the private key of the two bridge names is what it needs to serve them, and what it would need anyway) and nothing that could change DNS.
# Renewal: certbot's own timer on white renews at 30 days; the copy to the VM is `push` (by hand until the VM can pull — that needs one restricted key on white, which is the owner's to allow).
# No e-mail is given to Let's Encrypt (--register-unsafely-without-email): nothing about the owner leaves the house.
# Targets: WHITE (pi@192.168.50.11), VM (bmazur@89.169.132.49, VM_SSH_OPTS «-i ~/.ssh/pipe_cloud_vm»). One ssh attempt per step: a failure is reported, not retried.
set -euo pipefail

WHITE="${WHITE:-pi@192.168.50.11}"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
WHITE_SSH_OPTS="${WHITE_SSH_OPTS:-}"
CERT_NAME=bridge-names
NAMES=(bridge.ntlstl.dev api.bridge.ntlstl.dev)
VM_DIR=/etc/pipe-certs/$CERT_NAME
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60)

die() { echo "$*" >&2; exit 1; }
vm_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
white_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $WHITE_SSH_OPTS "$WHITE" "$@"; }

cmd_issue() {
  local dry=""; [ "${1:-}" = --dry-run ] && dry="--dry-run"
  [ -z "${1:-}" ] || [ "$1" = --dry-run ] || die "usage: $0 issue [--dry-run]"
  white_ssh 'command -v certbot >/dev/null 2>&1' || { echo "== installing certbot on white"; white_ssh 'sudo apt-get install -y -qq certbot >/dev/null 2>&1; command -v certbot' || die "certbot did not install on white"; }
  echo "== zone saved, then ${dry:+a STAGING dry run of }certbot (DNS-01 through REG.API)"
  # the hooks carry their own environment: certbot's renewal timer starts them with nothing
  local hook='env REGRU_ENV_FILE=/home/pi/.pipe-secrets/regru/env WAIT_SECS=300 /home/pi/pipe-dns/acme-hook.sh'
  white_ssh "cd ~/pipe-dns && mkdir -p ~/.local/state/pipe-dns && ./regru.sh backup ~/.local/state/pipe-dns/zone-before-certs-\$(date -u +%Y%m%dT%H%M%SZ).json >/dev/null && sudo certbot certonly $dry --manual --preferred-challenges dns \
    --manual-auth-hook '$hook auth' --manual-cleanup-hook '$hook cleanup' \
    -d ${NAMES[0]} -d ${NAMES[1]} --cert-name $CERT_NAME --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring"
}

cmd_push() {
  echo "== copying the certificate white → VM (dereferenced, one tar over two ssh sessions)"
  white_ssh "sudo tar -h -C /etc/letsencrypt/live/$CERT_NAME -c fullchain.pem privkey.pem" \
    | vm_ssh "sudo install -d -m 755 /etc/pipe-certs && sudo install -d -m 750 $VM_DIR && sudo tar -x -C $VM_DIR 2>/dev/null; sudo chmod 644 $VM_DIR/fullchain.pem; sudo chmod 600 $VM_DIR/privkey.pem; sudo chown root:root $VM_DIR/fullchain.pem $VM_DIR/privkey.pem; sudo ls -l $VM_DIR | tail -2"
  echo "== the VM's nginx: the two bridge vhosts use it (the old files are kept as *.pre-pipe-certs; nginx -t must pass or they are put back)"
  vm_ssh 'bash -s' <<REMOTE
set -u
DIR=$VM_DIR
changed=0
for n in ${NAMES[*]}; do
  f=/etc/nginx/sites-enabled/\$n
  [ -e "\$f" ] || { echo "no vhost \$f — nothing to point at the new certificate"; continue; }
  if grep -q "ssl_certificate \$DIR/fullchain.pem" "\$f"; then echo "\$n: already uses \$DIR"; continue; fi
  sudo cp -p "\$f" "\$f.pre-pipe-certs"
  sudo sed -i -E "s#ssl_certificate +[^;]+;#ssl_certificate \$DIR/fullchain.pem;#; s#ssl_certificate_key +[^;]+;#ssl_certificate_key \$DIR/privkey.pem;#" "\$f"
  changed=1; echo "\$n: pointed at \$DIR"
done
if [ "\$changed" = 1 ] || ! sudo nginx -t >/dev/null 2>&1; then
  if sudo nginx -t 2>/dev/null; then sudo systemctl reload nginx && echo "nginx reloaded"
  else
    echo "nginx -t FAILED — putting the old vhosts back" >&2
    for n in ${NAMES[*]}; do f=/etc/nginx/sites-enabled/\$n; [ -e "\$f.pre-pipe-certs" ] && sudo mv -f "\$f.pre-pipe-certs" "\$f"; done
    sudo nginx -t; exit 1
  fi
else sudo systemctl reload nginx && echo "nginx reloaded"; fi
REMOTE
}

cmd_status() {
  local rc=0 w v
  w="$(white_ssh "sudo openssl x509 -in /etc/letsencrypt/live/$CERT_NAME/fullchain.pem -noout -enddate 2>/dev/null | cut -d= -f2" || true)"
  v="$(vm_ssh "sudo openssl x509 -in $VM_DIR/fullchain.pem -noout -enddate 2>/dev/null | cut -d= -f2" || true)"
  days() { [ -n "$1" ] || { echo -1; return; }; python3 -c 'import sys,datetime,email.utils as u; d=u.parsedate_to_datetime(sys.argv[1]); print((d-datetime.datetime.now(datetime.timezone.utc)).days)' "$1" 2>/dev/null || echo -1; }
  local dw dv; dw="$(days "$w")"; dv="$(days "$v")"
  echo "white: ${w:-none} (${dw} days)"; echo "VM:    ${v:-none} (${dv} days)"
  [ "$dw" -ge 21 ] && [ "$dv" -ge 21 ] || { echo "under 21 days (or missing) on white or on the VM" >&2; rc=1; }
  return $rc
}

case "${1:-}" in
  issue) shift; cmd_issue "$@";;
  push) cmd_push;;
  status) cmd_status;;
  *) sed -n '3,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
