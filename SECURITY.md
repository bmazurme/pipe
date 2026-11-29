# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](../../security/advisories/new) rather than a
public issue or pull request. Include what you found, how to reproduce it, and
the affected component (`bridge`, `worker`, `sync`, `reports`, `harness`).

## Contributions

Pull requests from forks are welcome but are never merged automatically: CI on
a fork's PR runs without any secrets and needs maintainer approval, and
bridge's automation ignores PRs that do not come from this repository's own
branches.

## Automated scanning

- Dependabot opens weekly grouped version PRs (`.github/dependabot.yml`); CodeQL scans the code.
- A nightly workflow (`.github/workflows/security-scan.yml`) runs `npm audit --omit=dev` on every npm root (failing on high or worse, with dated exceptions in `scripts/audit-exceptions.json`), gitleaks over the full history (`.gitleaks.toml`) and Trivy over the published images. Each keeps a single tracking issue labelled `security`.
- A daily workflow (`.github/workflows/external-surface.yml`) checks that nothing but the intended ports answers from the internet.
