#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const severities = ['info', 'low', 'moderate', 'high', 'critical'];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const packageSegment = '(?:@[a-zA-Z0-9][a-zA-Z0-9._-]*/)?[a-zA-Z0-9][a-zA-Z0-9._-]*';
const nodePath = new RegExp(`^node_modules/${packageSegment}(?:/node_modules/${packageSegment})*$`);
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
const isVersion = value => typeof value === 'string' && value === value.trim() && versionPattern.test(value);
const isNodePath = value => typeof value === 'string' && value === value.trim() && nodePath.test(value);

function lockedFindingNode(lockfile, node, name) {
  assert(isNodePath(node), `Invalid finding node: ${name}`);
  const locked = Object.hasOwn(lockfile.packages, node) && lockfile.packages[node];
  // Lockfiles normally omit name; the canonical installation path supplies it.
  // Aliases and links with a conflicting or unknown identity are not supported.
  assert(isObject(locked) && !locked.link
    && node.split('node_modules/').at(-1) === name
    && (!Object.hasOwn(locked, 'name') || locked.name === name)
    && isVersion(locked.version), `Invalid locked finding identity: ${name} at ${node}`);
  return locked;
}

export function validateExceptionPolicy(policy, now = Date.now()) {
  assert(policy?.schemaVersion === 1 && Array.isArray(policy.exceptions), 'Invalid audit exception policy');
  for (const exception of policy.exceptions) {
    assert(isObject(exception)
      && /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(exception.advisory)
      && typeof exception.package === 'string' && exception.package.length > 0
      && typeof exception.scope === 'string' && exception.scope.length > 0
      && isVersion(exception.version)
      && typeof exception.resolved === 'string'
      && exception.resolved === `https://registry.npmjs.org/${exception.package}/-/${exception.package.split('/').at(-1)}-${exception.version}.tgz`
      && typeof exception.integrity === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(exception.integrity)
      && Array.isArray(exception.nodes) && exception.nodes.length > 0
      && exception.nodes.every(isNodePath)
      && severities.includes(exception.severity)
      && typeof exception.justification === 'string' && exception.justification.trim().length > 0,
    'Invalid audit exception');
    assert(/^\d{4}-\d{2}-\d{2}$/.test(exception.expires), 'Invalid audit exception expiry');
    const expiry = Date.parse(`${exception.expires}T00:00:00Z`);
    assert(Number.isFinite(expiry) && new Date(expiry).toISOString().slice(0, 10) === exception.expires, 'Invalid audit exception expiry');
    assert(now < expiry, `Expired audit exception: ${exception.advisory}`);
  }
}

export function evaluateAudit(report, { policy, lockfile, scope, threshold, npmStatus, now = Date.now() }) {
  assert(severities.includes(threshold), 'Invalid audit threshold');
  assert(report?.auditReportVersion === 2 && !report.error && isObject(report.vulnerabilities), 'Invalid npm audit report');
  const entries = Object.entries(report.vulnerabilities);
  const totals = report.metadata?.vulnerabilities;
  assert(isObject(totals)
    && Object.keys(totals).every(key => key === 'total' || severities.includes(key))
    && [...severities, 'total'].every(key => Number.isSafeInteger(totals[key]) && totals[key] >= 0),
  'Invalid npm audit severity counts');
  assert(totals.total === entries.length
    && severities.reduce((sum, severity) => sum + totals[severity], 0) === totals.total,
  'Incomplete npm audit report');
  assert(isObject(lockfile?.packages), 'Missing locked dependency tree');

  // Inspect advisory objects, not inherited package severities: allowing one
  // advisory must never hide a different advisory on the same dependency chain.
  const counts = Object.fromEntries(severities.map(severity => [severity, 0]));
  for (const [name, finding] of entries) {
    assert(isObject(finding) && finding.name === name && severities.includes(finding.severity)
      && Array.isArray(finding.via) && finding.via.length > 0
      && Array.isArray(finding.nodes) && finding.nodes.length > 0, `Invalid finding: ${name}`);
    for (const node of finding.nodes) lockedFindingNode(lockfile, node, name);
    counts[finding.severity]++;
    for (const via of finding.via) {
      if (typeof via === 'string') {
        assert(Object.hasOwn(report.vulnerabilities, via), `Missing advisory dependency: ${via}`);
      } else {
        assert(isObject(via) && via.name === name && via.dependency === name && typeof via.url === 'string'
          && typeof via.title === 'string' && severities.includes(via.severity), `Invalid advisory: ${name}`);
      }
    }
  }
  for (const severity of severities) {
    assert(totals[severity] === counts[severity], `Inconsistent npm audit severity count: ${severity}`);
  }
  // Cycles occur in peer dependency reports. Every finding must still resolve
  // to concrete advisories that explain its aggregate severity.
  for (const [name, finding] of entries) {
    const visited = new Set();
    const pending = [name];
    const advisorySeverities = new Set();
    while (pending.length) {
      const current = pending.pop();
      if (visited.has(current)) continue;
      visited.add(current);
      for (const via of report.vulnerabilities[current].via) {
        if (typeof via === 'string') pending.push(via);
        else advisorySeverities.add(via.severity);
      }
    }
    assert(advisorySeverities.size > 0, `Unresolved advisory chain: ${name}`);
    assert(advisorySeverities.has(finding.severity), `Unexplained aggregate severity: ${name} (${finding.severity})`);
  }

  // npm bases its exit status on raw package counts at the requested threshold,
  // including inherited findings. Reconcile those before applying any exception.
  const expectedStatus = severities.slice(severities.indexOf(threshold)).some(severity => counts[severity] > 0) ? 1 : 0;
  assert([0, 1].includes(npmStatus), 'npm audit did not complete successfully');
  assert(npmStatus === expectedStatus, `npm audit exit status ${npmStatus} is inconsistent with validated findings at ${threshold} threshold (expected ${expectedStatus})`);

  validateExceptionPolicy(policy, now);
  for (const exception of policy.exceptions.filter(candidate => candidate.scope === scope)) {
    for (const node of exception.nodes) {
      const locked = lockedFindingNode(lockfile, node, exception.package);
      assert(locked.version === exception.version && locked.resolved === exception.resolved
        && locked.integrity === exception.integrity, `Audit exception artifact mismatch: ${exception.package} at ${node}`);
    }
  }

  const blocking = [];
  const accepted = [];
  for (const [name, finding] of entries) {
    for (const via of finding.via.filter(isObject)) {
      const exception = policy.exceptions.find(candidate =>
        candidate.scope === scope && candidate.package === name
        && candidate.severity === finding.severity && candidate.severity === via.severity
        && via.url === `https://github.com/advisories/${candidate.advisory}`
        && finding.nodes.every(node => {
          const locked = lockfile.packages[node];
          return candidate.nodes.includes(node) && locked.version === candidate.version
            && locked.resolved === candidate.resolved && locked.integrity === candidate.integrity;
        }));
      if (exception) accepted.push(exception);
      else if (severities.indexOf(via.severity) >= severities.indexOf(threshold)) blocking.push(via);
    }
  }
  return { blocking, accepted, vulnerabilities: report.metadata.vulnerabilities };
}

function main() {
  const args = process.argv.slice(2);
  assert(args.length === 2 && args[0] === '--audit-level', 'Usage: npm-audit-gate.mjs --audit-level <severity>');
  assert(severities.includes(args[1]), 'Invalid audit threshold');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const scope = relative(root, process.cwd());
  assert(scope === 'ui', 'Audit exception gate must run in ui/');
  const result = spawnSync('npm', ['audit', ...args, '--json'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert(!result.error && !result.signal && [0, 1].includes(result.status), 'npm audit did not complete successfully');
  const evaluated = evaluateAudit(JSON.parse(result.stdout), {
    policy: JSON.parse(readFileSync(resolve(root, '.aiwg/security/audit-exceptions.json'), 'utf8')),
    lockfile: JSON.parse(readFileSync('package-lock.json', 'utf8')),
    scope,
    threshold: args[1],
    npmStatus: result.status,
  });
  console.log(`npm audit totals: ${JSON.stringify(evaluated.vulnerabilities)}`);
  for (const exception of evaluated.accepted) {
    console.log(`Accepted ${exception.advisory} (${exception.package}), expires ${exception.expires}: ${exception.justification}`);
  }
  for (const advisory of evaluated.blocking) console.error(`${advisory.severity}: ${advisory.title} — ${advisory.url}`);
  if (evaluated.blocking.length) process.exitCode = 1;
  else console.log(`Audit gate passed at ${args[1]} threshold`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(); }
  catch (error) { console.error(`Audit gate failed: ${error.message}`); process.exitCode = 1; }
}
