# npm audit exceptions

Exceptions follow the development process guide's security audit policy. The
machine-readable allowlist is `audit-exceptions.json`; the UI workflow applies it
through `scripts/ci/npm-audit-gate.mjs`. Agent-proxy retains its unfiltered audits.
Raw `npm audit` continues to report accepted findings and return its normal exit
status. The gate accepts only a matching advisory, severity, package, locked
version, resolved tarball URL, integrity, installation path, and component. Every
finding node must have a canonical installation path and a matching locked
package name with a valid version; concrete advisory name and dependency fields
must both match the finding. npm's exit status must agree with the validated raw
counts at the requested threshold before exceptions apply. Expired exceptions,
artifact mismatches, malformed reports, audit service failures, and other
high/critical findings fail the gate.

## Active exceptions

None. `audit-exceptions.json` contains an empty list, so every high or critical
UI finding blocks the gate.

## Retired exceptions

### GHSA-vfj7-8cjw-p6xm — braces 3.0.3 (retired 2026-11-29)

- **Accepted:** 2026-10-14. **Expired:** 2026-11-14 (00:00 UTC).
- **Retirement reason:** GitHub withdrew the advisory on 2026-10-23
  (`withdrawn_at: 2026-10-23T12:53:02Z`; summary now "Withdrawn Advisory"), and
  `npm audit` no longer reports `braces`. The locked artifact is unchanged
  (`braces` 3.0.3, the registry's latest). The expired entry failed
  `validateExceptionPolicy` and therefore the UI Quality Gate on main `e524b427`.
- **If the advisory is reinstated:** a new exception needs a fresh review,
  pinned artifact, justification and expiry; this record is not a standing waiver.

The remaining low-severity KaTeX and Mermaid advisories are below the workflow's high
threshold; they are not allowlisted. Its remediation requires leaving the current 0.16 API
line and needs separate compatibility review. Other severities keep the existing
policy in the development process guide.
