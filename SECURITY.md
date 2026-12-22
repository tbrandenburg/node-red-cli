# Security Policy 🔒

## Supported Versions

Security fixes are currently considered for the latest version on the `main`
branch. This project is under active development and does not yet promise a
long-term support window.

## Reporting a Vulnerability

Please do not report security vulnerabilities in a public issue.

Use GitHub's private vulnerability reporting for this repository when
available. If it is not available, contact the repository owner privately
through GitHub with:

- a clear description of the issue
- affected versions or configuration
- reproducible steps or a minimal example
- potential impact
- a suggested mitigation, if known

Do not include secrets or private production flows in a report. Replace them
with minimal synthetic examples.

You can expect an acknowledgement within seven days. We will investigate,
coordinate a fix, and publish appropriate disclosure information after a
solution is available.

## Security Considerations

The runtime executes the loaded Node-RED flow with the permissions of the host
process. Run untrusted flows only in an isolated environment and use suitable
OS-level restrictions. Do not expose credentials, private flow definitions, or
runtime diagnostics through command output.

## Dependency Audit Policy

`make audit` prints the full npm audit report and rejects every finding except
specific, time-limited exceptions for the vulnerable versions bundled inside
Node-RED's npm dependency. The exceptions in `scripts/audit-exceptions.json`
record each advisory ID, severity, exact package version/location, expiration
(UTC), and upstream tracking link. The initial exceptions expire on January 21, 2027. New advisories, changed versions or locations, severity changes, expired
active exceptions, or failed/malformed scans cause the policy check to fail.
Unused exceptions are reported for removal. Review the upstream fix before
renewing an exception; do not generate exceptions automatically from new audits.

A passed policy audit is not a clean dependency scan. Use `make audit-strict`
for the original unfiltered zero-findings check. The separate Audit workflow
runs on pull requests, pushes to main, and a weekly schedule, and continues to
show all findings while the upstream fixes are pending.
