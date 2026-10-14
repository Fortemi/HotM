import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { evaluateAudit, validateExceptionPolicy } from './npm-audit-gate.mjs';

const syntheticException = {
  advisory: 'GHSA-aaaa-bbbb-cccc', package: 'vulnerable', scope: 'ui',
  version: '1.2.3',
  resolved: 'https://registry.npmjs.org/vulnerable/-/vulnerable-1.2.3.tgz',
  integrity: `sha512-${Buffer.alloc(64, 1).toString('base64')}`,
  nodes: ['node_modules/vulnerable'], severity: 'high',
  expires: '2026-02-01', justification: 'Synthetic exception for evaluator tests.',
};
const emptyTotals = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };

function fixture() {
  return {
    report: {
      auditReportVersion: 2,
      metadata: { vulnerabilities: { ...emptyTotals, high: 3, total: 3 } },
      vulnerabilities: {
        vulnerable: {
          name: 'vulnerable', severity: 'high', nodes: ['node_modules/vulnerable'],
          via: [{ name: 'vulnerable', dependency: 'vulnerable', severity: 'high', title: 'Synthetic advisory', url: `https://github.com/advisories/${syntheticException.advisory}` }],
        },
        dependent: { name: 'dependent', severity: 'high', nodes: ['node_modules/dependent'], via: ['vulnerable'] },
        root: { name: 'root', severity: 'high', nodes: ['node_modules/root'], via: ['dependent'] },
      },
    },
    options: {
      policy: { schemaVersion: 1, exceptions: [structuredClone(syntheticException)] },
      scope: 'ui', threshold: 'high', npmStatus: 1, now: Date.parse('2026-01-01T00:00:00Z'),
      lockfile: { packages: {
        'node_modules/vulnerable': { version: syntheticException.version, resolved: syntheticException.resolved, integrity: syntheticException.integrity },
        'node_modules/dependent': { version: '2.0.0' },
        'node_modules/root': { version: '3.0.0' },
      } },
    },
  };
}

function setChainSeverity(report, severity) {
  for (const finding of Object.values(report.vulnerabilities)) {
    finding.severity = severity;
    for (const via of finding.via) {
      if (typeof via === 'object') via.severity = severity;
    }
  }
  report.metadata.vulnerabilities = { ...emptyTotals, [severity]: 3, total: 3 };
}

test('production exception policy is valid independently of evaluator fixtures', () => {
  const policy = JSON.parse(readFileSync(new URL('../../.aiwg/security/audit-exceptions.json', import.meta.url), 'utf8'));
  assert.doesNotThrow(() => validateExceptionPolicy(policy));
});

test('accepts only the matching advisory and its inherited package findings', () => {
  const { report, options } = fixture();
  const result = evaluateAudit(report, options);
  assert.equal(result.accepted.length, 1);
  assert.deepEqual(result.blocking, []);
});

test('another high advisory on the allowed package still blocks', () => {
  const { report, options } = fixture();
  report.vulnerabilities.vulnerable.via.push({ name: 'vulnerable', dependency: 'vulnerable', severity: 'high', title: 'New advisory', url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' });
  assert.equal(evaluateAudit(report, options).blocking.length, 1);
});

test('another critical advisory on a dependent package still blocks', () => {
  const { report, options } = fixture();
  report.vulnerabilities.root.via.push({ name: 'root', dependency: 'root', severity: 'critical', title: 'Unrelated advisory', url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' });
  report.vulnerabilities.root.severity = 'critical';
  report.metadata.vulnerabilities.high = 2;
  report.metadata.vulnerabilities.critical = 1;
  assert.equal(evaluateAudit(report, options).blocking.length, 1);
});

test('changed advisory and package severity is not allowlisted', () => {
  const { report, options } = fixture();
  setChainSeverity(report, 'critical');
  assert.equal(evaluateAudit(report, options).blocking.length, 1);
});

test('critical direct or inherited findings cannot be explained by the high exception', () => {
  for (const name of ['vulnerable', 'dependent', 'root']) {
    const { report, options } = fixture();
    report.vulnerabilities[name].severity = 'critical';
    report.metadata.vulnerabilities.high = 2;
    report.metadata.vulnerabilities.critical = 1;
    assert.throws(() => evaluateAudit(report, options), /Unexplained aggregate severity/);
  }
});

test('a lower aggregate severity must also be explained by a reachable advisory', () => {
  const { report, options } = fixture();
  report.vulnerabilities.root.severity = 'low';
  report.metadata.vulnerabilities.high = 2;
  report.metadata.vulnerabilities.low = 1;
  assert.throws(() => evaluateAudit(report, options), /Unexplained aggregate severity/);
});

test('exception severity must match both the package finding and the concrete advisory', () => {
  const { report, options } = fixture();
  setChainSeverity(report, 'critical');
  report.vulnerabilities.vulnerable.via.push({ name: 'vulnerable', dependency: 'vulnerable', severity: 'high', title: 'Synthetic advisory', url: `https://github.com/advisories/${syntheticException.advisory}` });
  const result = evaluateAudit(report, options);
  assert.deepEqual(result.accepted, []);
  assert.equal(result.blocking.length, 2);
});

test('exception cannot apply to another component or valid unapproved path', () => {
  for (const change of [
    ({ options }) => { options.scope = 'agent-proxy'; },
    ({ report, options }) => {
      const node = 'node_modules/other/node_modules/vulnerable';
      options.lockfile.packages[node] = { ...options.lockfile.packages['node_modules/vulnerable'] };
      report.vulnerabilities.vulnerable.nodes.push(node);
    },
    ({ report, options }) => {
      const node = 'node_modules/other/node_modules/vulnerable';
      options.lockfile.packages[node] = { ...options.lockfile.packages['node_modules/vulnerable'] };
      report.vulnerabilities.vulnerable.nodes = [node];
    },
  ]) {
    const data = fixture();
    change(data);
    assert.equal(evaluateAudit(data.report, data.options).blocking.length, 1);
  }
});

test('every finding rejects null, non-string and noncanonical node paths', () => {
  for (const name of ['vulnerable', 'dependent', 'root']) {
    for (const node of [null, undefined, 42, {}, [], '', 'vulnerable', '/node_modules/vulnerable',
      'node_modules/../vulnerable', 'node_modules/./vulnerable', 'node_modules//vulnerable',
      'node_modules/vulnerable/', 'node_modules\\vulnerable', 'node_modules/vulnerable\n']) {
      const { report, options } = fixture();
      report.vulnerabilities[name].nodes = [node];
      assert.throws(() => evaluateAudit(report, options), /Invalid finding node/);
    }
  }
});

test('every finding node needs its own matching locked package identity and version', () => {
  for (const name of ['vulnerable', 'dependent', 'root']) {
    for (const entry of [undefined, null, [], {}, { version: null }, { version: 123 },
      { version: '' }, { version: 'unknown' }, { version: '01.2.3' }, { version: '1.2.3-01' },
      { version: '1.2.3', name: 'other' }, { version: '1.2.3', name: null }, { version: '1.2.3', link: true }]) {
      const { report, options } = fixture();
      options.lockfile.packages[`node_modules/${name}`] = entry;
      assert.throws(() => evaluateAudit(report, options), /Invalid locked finding identity/);
    }
    const { report, options } = fixture();
    report.vulnerabilities[name].nodes = ['node_modules/deceptive'];
    options.lockfile.packages['node_modules/deceptive'] = { name, version: '1.2.3' };
    assert.throws(() => evaluateAudit(report, options), /Invalid locked finding identity/);
    report.vulnerabilities[name].nodes = [`node_modules/${name}`, `node_modules/nested/node_modules/${name}`];
    assert.throws(() => evaluateAudit(report, options), /Invalid locked finding identity/);
  }
});

test('canonical nested and scoped nodes are validated without hiding inherited findings', () => {
  const { report, options } = fixture();
  const node = 'node_modules/@scope/parent/node_modules/dependent';
  report.vulnerabilities.dependent.nodes = [node];
  options.lockfile.packages[node] = { name: 'dependent', version: '2.0.0-beta.1+build.2' };
  report.vulnerabilities['@scope/root'] = { ...report.vulnerabilities.root, name: '@scope/root', nodes: ['node_modules/@scope/root'] };
  delete report.vulnerabilities.root;
  options.lockfile.packages['node_modules/@scope/root'] = { name: '@scope/root', version: '3.0.0' };
  assert.deepEqual(evaluateAudit(report, options).blocking, []);
});

test('concrete advisory name and dependency must both match its finding package', () => {
  for (const key of ['name', 'dependency']) {
    for (const value of ['different-package', null, undefined, 1, {}, []]) {
      const { report, options } = fixture();
      report.vulnerabilities.vulnerable.via[0][key] = value;
      assert.throws(() => evaluateAudit(report, options), /Invalid advisory/);
    }
  }
});

test('exception pins the exact locked package, version, tarball and integrity', () => {
  for (const [key, value] of [
    ['name', 'another-package'], ['version', '1.2.2'],
    ['resolved', 'https://registry.npmjs.org/vulnerable/-/vulnerable-1.2.2.tgz'],
    ['resolved', 'git+https://example.com/vulnerable'], ['resolved', undefined],
    ['integrity', `sha512-${Buffer.alloc(64, 2).toString('base64')}`], ['integrity', undefined],
  ]) {
    const { report, options } = fixture();
    options.lockfile.packages['node_modules/vulnerable'][key] = value;
    assert.throws(() => evaluateAudit(report, options), /Invalid locked finding identity|Audit exception artifact mismatch/);
  }
});

test('invalid or missing exception artifact pins fail closed', () => {
  for (const [key, value] of [
    ['package', 'another-package'], ['version', undefined], ['version', ['1.2.3']],
    ['resolved', undefined], ['resolved', 'https://registry.npmjs.org/vulnerable/-/vulnerable-1.2.2.tgz'],
    ['integrity', undefined], ['integrity', ''], ['integrity', 'sha512-invalid'],
  ]) {
    const { report, options } = fixture();
    options.policy.exceptions[0][key] = value;
    assert.throws(() => evaluateAudit(report, options), /Invalid audit exception/);
  }
});

test('exception expires at the start of its expiry date in UTC', () => {
  const { report, options } = fixture();
  options.now = Date.parse(`${syntheticException.expires}T00:00:00Z`);
  assert.throws(() => evaluateAudit(report, options), /Expired/);
});

test('invalid exception dates and missing justifications fail closed', () => {
  for (const change of [
    options => { options.policy.exceptions[0].expires = '2026-02-31'; },
    options => { options.policy.exceptions[0].expires = 'never'; },
    options => { options.policy.exceptions[0].justification = ''; },
  ]) {
    const { report, options } = fixture();
    change(options);
    assert.throws(() => evaluateAudit(report, options), /Invalid audit exception/);
  }
});

test('service errors, incomplete reports and dangling dependencies fail closed', () => {
  for (const change of [
    report => { report.error = { code: 'ENOAUDIT' }; },
    report => { report.auditReportVersion = 1; },
    report => { report.metadata.vulnerabilities.total = 0; },
    report => { report.vulnerabilities.root.via.push('missing'); },
    report => { report.vulnerabilities.vulnerable.via[0].severity = 'unknown'; },
    report => { report.vulnerabilities.vulnerable.via = []; },
  ]) {
    const { report, options } = fixture();
    change(report);
    assert.throws(() => evaluateAudit(report, options));
  }
});

test('empty finding maps cannot hide reported high vulnerabilities', () => {
  const { report, options } = fixture();
  report.vulnerabilities = {};
  report.metadata.vulnerabilities = { ...emptyTotals, high: 1 };
  assert.throws(() => evaluateAudit(report, options), /Incomplete npm audit report/);
  report.metadata.vulnerabilities.total = 1;
  assert.throws(() => evaluateAudit(report, options), /Incomplete npm audit report/);
});

test('every severity count must match the finding map even when totals agree', () => {
  for (const severity of ['info', 'low', 'moderate', 'critical']) {
    const { report, options } = fixture();
    report.metadata.vulnerabilities.high = 2;
    report.metadata.vulnerabilities[severity] = 1;
    assert.throws(() => evaluateAudit(report, options), /Inconsistent npm audit severity count/);
  }
});

test('severity counts must be complete nonnegative integers with no unknown categories', () => {
  for (const key of Object.keys(emptyTotals)) {
    for (const value of [-1, 0.5, '0', null, undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      const { report, options } = fixture();
      report.metadata.vulnerabilities[key] = value;
      assert.throws(() => evaluateAudit(report, options), /Invalid npm audit severity counts/);
    }
  }
  const { report, options } = fixture();
  report.metadata.vulnerabilities.unknown = 1;
  assert.throws(() => evaluateAudit(report, options), /Invalid npm audit severity counts/);
});

test('peer dependency cycles preserve concrete advisories and explain severity', () => {
  const { report, options } = fixture();
  report.vulnerabilities.dependent.via.push('root');
  assert.deepEqual(evaluateAudit(report, options).blocking, []);
  report.vulnerabilities.root.severity = 'critical';
  report.metadata.vulnerabilities.high = 2;
  report.metadata.vulnerabilities.critical = 1;
  assert.throws(() => evaluateAudit(report, options), /Unexplained aggregate severity/);
  report.vulnerabilities.root.severity = 'high';
  report.metadata.vulnerabilities.high = 3;
  report.metadata.vulnerabilities.critical = 0;
  report.vulnerabilities.vulnerable.via = ['root'];
  assert.throws(() => evaluateAudit(report, options), /Unresolved advisory chain/);
});

test('lower severity findings retain the requested audit threshold', () => {
  const { report, options } = fixture();
  setChainSeverity(report, 'moderate');
  options.npmStatus = 0;
  assert.deepEqual(evaluateAudit(report, options).blocking, []);
  options.threshold = 'moderate';
  options.npmStatus = 1;
  assert.equal(evaluateAudit(report, options).blocking.length, 1);
});

test('an empty exception list blocks unexcepted advisories and accepts a clean report', () => {
  const { report, options } = fixture();
  options.policy.exceptions = [];
  const result = evaluateAudit(report, options);
  assert.deepEqual(result.accepted, []);
  assert.equal(result.blocking.length, 1);
  report.vulnerabilities = {};
  report.metadata.vulnerabilities = { ...emptyTotals };
  options.npmStatus = 0;
  assert.deepEqual(evaluateAudit(report, options).blocking, []);
});

test('a clean report passes without an exception match', () => {
  const { report, options } = fixture();
  report.vulnerabilities = {};
  report.metadata.vulnerabilities = { ...emptyTotals };
  options.npmStatus = 0;
  assert.deepEqual(evaluateAudit(report, options).blocking, []);
});

function runCli({ report, options }, { status, threshold = 'high' }) {
  const root = mkdtempSync(join(tmpdir(), 'hotm-audit-cli-'));
  try {
    for (const directory of ['scripts/ci', '.aiwg/security', 'ui', 'bin']) mkdirSync(join(root, directory), { recursive: true });
    copyFileSync(new URL('./npm-audit-gate.mjs', import.meta.url), join(root, 'scripts/ci/npm-audit-gate.mjs'));
    // Keep the CLI fixture independent of the production policy and wall clock.
    const policy = structuredClone(options.policy);
    for (const exception of policy.exceptions) exception.expires = '2999-01-01';
    writeFileSync(join(root, '.aiwg/security/audit-exceptions.json'), JSON.stringify(policy));
    writeFileSync(join(root, 'ui/package-lock.json'), JSON.stringify(options.lockfile));
    writeFileSync(join(root, 'report.json'), JSON.stringify(report));
    const mockNpm = join(root, 'bin/npm');
    writeFileSync(mockNpm, `#!${process.execPath}\nconst { readFileSync, writeFileSync } = require('node:fs');\nwriteFileSync(process.env.HOTM_AUDIT_ARGS, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write(readFileSync(process.env.HOTM_AUDIT_REPORT, 'utf8'));\nprocess.exit(Number(process.env.HOTM_AUDIT_STATUS));\n`);
    chmodSync(mockNpm, 0o755);
    const result = spawnSync(process.execPath, [join(root, 'scripts/ci/npm-audit-gate.mjs'), '--audit-level', threshold], {
      cwd: join(root, 'ui'), encoding: 'utf8', timeout: 10000,
      env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`,
        HOTM_AUDIT_ARGS: join(root, 'args.json'), HOTM_AUDIT_REPORT: join(root, 'report.json'), HOTM_AUDIT_STATUS: String(status) },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'args.json'), 'utf8')), ['audit', '--audit-level', threshold, '--json']);
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const scenario of ['clean', 'below threshold', 'blocking', 'excepted']) {
  for (const status of [0, 1]) {
    test(`CLI reconciles npm status ${status} with ${scenario} report before exceptions`, () => {
      const data = fixture();
      if (scenario === 'clean') {
        data.report.vulnerabilities = {};
        data.report.metadata.vulnerabilities = { ...emptyTotals };
      } else if (scenario === 'below threshold') {
        setChainSeverity(data.report, 'moderate');
      } else if (scenario === 'blocking') {
        data.options.policy.exceptions = [];
      }
      const expectedNpmStatus = ['blocking', 'excepted'].includes(scenario) ? 1 : 0;
      const result = runCli(data, { status });
      const consistent = status === expectedNpmStatus;
      assert.equal(result.status, consistent && scenario !== 'blocking' ? 0 : 1);
      if (!consistent) {
        assert.match(result.stderr, /exit status .* inconsistent with validated findings/);
        assert.doesNotMatch(result.stdout, /Accepted|Audit gate passed/);
      } else if (scenario === 'blocking') assert.match(result.stderr, /high: Synthetic advisory/);
      else assert.match(result.stdout, /Audit gate passed at high threshold/);
      if (consistent && scenario === 'excepted') assert.match(result.stdout, /Accepted GHSA-aaaa-bbbb-cccc/);
    });
  }
}

test('CLI reconciles status at the requested moderate threshold', () => {
  const data = fixture();
  setChainSeverity(data.report, 'moderate');
  const inconsistent = runCli(data, { status: 0, threshold: 'moderate' });
  assert.equal(inconsistent.status, 1);
  assert.match(inconsistent.stderr, /inconsistent with validated findings at moderate threshold/);
  const blocking = runCli(data, { status: 1, threshold: 'moderate' });
  assert.equal(blocking.status, 1);
  assert.match(blocking.stderr, /moderate: Synthetic advisory/);
});

test('CLI rejects unexpected npm status even with an otherwise excepted report', () => {
  const result = runCli(fixture(), { status: 2 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /npm audit did not complete successfully/);
  assert.doesNotMatch(result.stdout, /Accepted|Audit gate passed/);
});

test('CLI validates malformed reports before accepting findings or reconciling status', () => {
  for (const mutate of [
    report => { report.vulnerabilities.dependent.nodes = [null]; },
    report => { report.vulnerabilities.vulnerable.via[0].dependency = 'other'; },
    report => { report.metadata.vulnerabilities.high = 0; },
  ]) {
    const data = fixture();
    mutate(data.report);
    const result = runCli(data, { status: 1 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid finding node|Invalid advisory|Incomplete npm audit report/);
    assert.doesNotMatch(result.stdout, /Accepted|Audit gate passed/);
  }
});
