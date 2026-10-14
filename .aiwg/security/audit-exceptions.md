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

## GHSA-vfj7-8cjw-p6xm — braces 3.0.3

- **Advisory:** https://github.com/advisories/GHSA-vfj7-8cjw-p6xm
- **Component:** UI build tooling; `node_modules/braces` only.
- **Pinned artifact:** `https://registry.npmjs.org/braces/-/braces-3.0.3.tgz`;
  version and SHA-512 integrity must exactly match `audit-exceptions.json`.
- **Accepted:** 2026-10-14. **Expires:** 2026-11-14 (00:00 UTC).
- **Reason:** The registry's latest `braces` is 3.0.3, and the advisory lists no
  patched version. npm's suggested remediation migrates Tailwind CSS 3 to 4,
  which requires a separate configuration and styling migration.
- **Exposure and mitigation:** `npm ls braces --all` traces this dependency to
  Tailwind's Chokidar and Micromatch/Fast-glob build/watch tooling. The content
  patterns in `ui/tailwind.config.js` are repository-owned, fixed globs. User note
  content does not configure them. Build only reviewed repository configuration;
  the deployed SPA contains generated CSS and does not execute these Node tools.
- **Follow-up:** Check for a patched registry release before expiry and remove
  the exception when remediation is available. Git dependencies and local patched
  packages are not permitted substitutes.

The remaining low-severity KaTeX advisory is below the workflow's high threshold;
it is not allowlisted. Its remediation requires leaving the current 0.16 API
line and needs separate compatibility review. Other severities keep the existing
policy in the development process guide.
