# External surface (S12)

What answers on the deployment's public addresses, seen **from the internet** — and an alarm when something does that should not.

| File | What it is |
|---|---|
| `scan.sh` | connects to ~70 risky TCP ports on each public name (`SCAN_HOSTS`), compares what answered with the baseline |
| `baseline.txt` | the ports that are **meant** to be public, one `host port` per line — changing it is a pull request, which is the record of the decision |
| `test.sh` | tests of the scan against local listeners (run in CI: `infra scripts`) |
| `../../.github/workflows/external-surface.yml` | runs the scan daily from GitHub's side; opens / updates / closes an issue labelled `exposure`, and writes to Telegram when the bot secrets are set |

## Why it runs on GitHub, and what guards against a wrong answer

The first version of this check was `nc -z` from the owner's Mac, and it said the cloud VM was wide open. It was not: the Mac's traffic goes through a VPN/proxy interface (`utun`) that accepts **every** connection, so every port looked open, the closed control port 12345 included (DEVELOPMENT-PLAN.md §8.3). So:

- the scan runs on a GitHub runner, whose path to the host is an ordinary one;
- each host is first tried on two **control ports** nothing listens on (`CONTROL_PORTS`, 12345 and 54321). If either answers, that host's result is discarded (`CONTROL …`, exit 2) instead of believed. The workflow then warns, and neither opens nor closes an issue.

## What it reports

```
OPEN host port            every port that answered
UNEXPECTED host port      answered and is not in the baseline        → exit 1, the issue is opened
MISSING host port         in the baseline and did not answer          (informational: external-probe.yml watches that 443 answers)
CONTROL host port         a control port answered: do not trust this host's result   → exit 2
UNRESOLVED host           the name did not resolve                    → exit 2
host 22/password-login    sshd there still accepts a password or a keyboard-interactive prompt (keys only is the goal, CLOUD-FIRST-PLAN.md S9)
```

The password check asks `ssh` for a login with no methods, which makes the server list what it would accept («Permission denied (publickey,password).») — no credential is ever sent. An sshd that must keep a password login can say so in the baseline: `host 22/password-login`.

The issue is commented again only when the set of unexpected ports **changes** (the last comment carries it as `Unexpected: …`), and closes itself when the surface is back to the baseline.

## The baseline

It holds what was measured, not what is hoped: `ntlstl.dev` (the Yandex Cloud VM; `notes.` is the same address) answers on 22 and 443; `bridge.ntlstl.dev` (the home address) on 80 and 443. If the first run lists more — for example on the home router — that is the check working: close it, or add the line once it is known to be intended. Not scanned: UDP (WireGuard, VPN transports — a silent UDP port cannot be told from a closed one), and `places.ntlstl.dev`, which is a different Yandex Cloud address that this deployment does not own.

## Running it by hand

From a machine on a **plain** connection (not behind the VPN — the control ports will say so if it is):

```bash
bash infra/external-surface/scan.sh                 # the default hosts and baseline
SCAN_HOSTS="example.org" PORTS="22 443" bash infra/external-surface/scan.sh --baseline my-baseline.txt
bash infra/external-surface/test.sh                 # the scan's own tests
```
