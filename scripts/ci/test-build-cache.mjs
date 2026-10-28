import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { identityKey, trusted, observe, trim, compilationArgs } from './build-cache.mjs';

test('trust defaults closed for PR, develop, unknown CI and non-release tags', () => {
  for (const env of [
    { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/heads/main' },
    { GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_REF: 'refs/heads/main' },
    { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/develop' },
    { CI: 'true' }, { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/dev-latest' }
  ]) assert.equal(trusted(env), false);
  assert.equal(trusted({ GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' }), true);
  assert.equal(trusted({ GITHUB_EVENT_NAME: 'create', GITHUB_REF: 'refs/tags/v2026.10.1' }), true);
});

test('metrics count observed records and do not confuse presence or DONE with cache hits', () => {
  const counts = Object.fromEntries(['cargoRecords','cargoFresh','cargoCompiled','cargoFreshVerbose','cargoCompiledVerbose','npmHit','npmMiss','npmRevalidated','buildkitCached','buildkitDone'].map(key => [key, 0]));
  for (const line of ['{"reason":"compiler-artifact","fresh":true}', '{"reason":"compiler-artifact","fresh":false}', '#12 CACHED', '#13 DONE 0.2s', 'npm http fetch GET 200 https://example.invalid/a 1ms (cache hit)', 'npm http fetch GET 200 https://example.invalid/b 1ms (cache miss)', 'entryPresent=true', 'invalid json']) observe(line, counts);
  assert.equal(counts.cargoFresh, 1); assert.equal(counts.cargoCompiled, 1);
  assert.equal(counts.buildkitCached, 1); assert.equal(counts.buildkitDone, 1);
  assert.equal(counts.npmHit, 1); assert.equal(counts.npmMiss, 1);
});

test('bounded retention evicts oldest owned entries, preserves unrelated legacy files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hotm-trim-test-'));
  try {
    const old = path.join(root, 'a'.repeat(64)); const fresh = path.join(root, 'b'.repeat(64));
    for (const dir of [old, fresh]) { fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'data'), 'x'.repeat(100)); }
    fs.utimesSync(old, new Date(0), new Date(0));
    fs.writeFileSync(path.join(root, 'legacy-cache'), 'preserve');
    assert.equal(trim(root, 100), 100);
    assert.equal(fs.existsSync(old), false); assert.equal(fs.existsSync(fresh), true);
    assert.equal(fs.readFileSync(path.join(root, 'legacy-cache'), 'utf8'), 'preserve');
    trim(root, 0); assert.equal(fs.existsSync(fresh), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('helper executes on present cache; actual npm/lock/platform identity invalidates; cold storage fallback and failure propagation', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'hotm-cache-test-'));
  const helper = path.resolve('scripts/ci/build-cache.mjs');
  try {
    fs.mkdirSync(path.join(fixture, 'bin')); fs.mkdirSync(path.join(fixture, 'ui'));
    fs.writeFileSync(path.join(fixture, 'ui/package-lock.json'), '{"lockfileVersion":3}');
    fs.writeFileSync(path.join(fixture, 'ui/package.json'), '{}');
    fs.writeFileSync(path.join(fixture, 'bin/git'), '#!/bin/sh\ncase "$*" in *show-toplevel*) printf "%s\\n" "$HOTM_FIXTURE";; *) printf "test-source\\n";; esac\n', { mode: 0o755 });
    fs.writeFileSync(path.join(fixture, 'bin/npm'), '#!/bin/sh\nprintf "%s\\n" "${HOTM_TEST_NPM_VERSION:-10.0.0}"\n', { mode: 0o755 });
    const env = { ...process.env, CI: '', GITHUB_EVENT_NAME: '', GITHUB_REF: '', HOTM_FIXTURE: fixture, HOTM_CACHE_ROOT: path.join(fixture, 'cache'), HOTM_CACHE_COLD: '', PATH: path.join(fixture, 'bin') + path.delimiter + process.env.PATH };
    for (const name of ['rustc', 'cargo', 'cc', 'pkg-config']) fs.writeFileSync(path.join(fixture, 'bin', name), '#!/bin/sh\nprintf "%s\\n" "${HOTM_TEST_NATIVE_VERSION:-test-toolchain-1}"\n', { mode: 0o755 });
    fs.mkdirSync(path.join(fixture, 'ui/src-tauri'));
    fs.writeFileSync(path.join(fixture, 'ui/src-tauri/Cargo.lock'), 'lock-v1');
    const fakeCommand = path.join(fixture, 'command.mjs');
    fs.writeFileSync(fakeCommand, "import fs from 'node:fs'; fs.appendFileSync('runs', 'x'); process.exit(Number(process.env.HOTM_TEST_EXIT || 0));");
    const run = (extra = {}, code = 0, kind = 'npm', flags = [], commandArgs = []) => {
      const r = spawnSync(process.execPath, [helper, kind, ...flags, '--', process.execPath, fakeCommand, ...commandArgs], { cwd: fixture, env: { ...env, ...extra, HOTM_TEST_EXIT: String(code) }, encoding: 'utf8' });
      assert.equal(r.status, code, r.stderr);
      const out = path.join(fixture, 'ui/test-results/build-cache');
      const file = fs.readdirSync(out).sort().at(-1);
      const receipt = JSON.parse(fs.readFileSync(path.join(out, file)));
      fs.rmSync(path.join(out, file));
      return receipt;
    };
    const first = run(); const second = run();
    assert.equal(first.entryPresent, false); assert.equal(second.entryPresent, true);
    assert.equal(fs.readFileSync(path.join(fixture, 'runs'), 'utf8'), 'xx');
    fs.writeFileSync(path.join(fixture, 'ui/package-lock.json'), '{"lockfileVersion":3,"changed":true}');
    assert.notEqual(run().key, first.key);
    assert.notEqual(run({ HOTM_TEST_NPM_VERSION: '11.0.0' }).key, second.key);
    assert.equal(run({ HOTM_CACHE_COLD: '1' }).persistent, false);
    assert.equal(run({ GITHUB_EVENT_NAME: 'pull_request' }).persistent, false);
    const blocker = path.join(fixture, 'not-directory'); fs.writeFileSync(blocker, 'x');
    assert.equal(run({ HOTM_CACHE_ROOT: blocker }).persistent, false);
    assert.equal(run({}, 7).exitCode, 7);
    const rust = run({}, 0, 'rust');
    assert.equal(run({}, 0, 'rust').key, rust.key);
    assert.notEqual(run({ RUSTFLAGS: '-C debuginfo=0' }, 0, 'rust').key, rust.key);
    assert.notEqual(run({ CARGO_BUILD_TARGET: 'aarch64-unknown-linux-gnu' }, 0, 'rust').key, rust.key);
    assert.notEqual(run({ HOTM_TEST_NATIVE_VERSION: 'test-toolchain-2' }, 0, 'rust').key, rust.key);
    assert.notEqual(run({}, 0, 'rust', ['different-feature-scope']).key, rust.key);
    assert.notEqual(run({}, 0, 'rust', [], ['--features', 'feature-a']).key, rust.key);
    const lock = path.join(env.HOTM_CACHE_ROOT, 'hotm-build-cache-v1/.heavy-lock');
    fs.mkdirSync(lock);
    const before = fs.readFileSync(path.join(fixture, 'runs'), 'utf8');
    const busy = spawnSync(process.execPath, [helper, 'npm', '--', process.execPath, fakeCommand], { cwd: fixture, env, encoding: 'utf8' });
    assert.equal(busy.status, 0, busy.stderr);
    assert.equal(fs.readFileSync(path.join(fixture, 'runs'), 'utf8'), before + 'x');
    assert.equal(fs.existsSync(lock), true);
    const out = path.join(fixture, 'ui/test-results/build-cache');
    const busyFile = fs.readdirSync(out).sort().at(-1);
    const busyReceipt = JSON.parse(fs.readFileSync(path.join(out, busyFile)));
    assert.equal(busyReceipt.lockOccupied, true); assert.equal(busyReceipt.persistent, false);
    assert.equal(busyReceipt.cold, true);
    fs.rmSync(path.join(out, busyFile));
    fs.rmSync(lock, { recursive: true });
    fs.writeFileSync(path.join(fixture, 'ui/src-tauri/Cargo.lock'), 'lock-v2');
    assert.notEqual(run({}, 0, 'rust').key, rust.key);
    assert.notEqual(identityKey({ arch: 'arm64' }), identityKey({ arch: 'x64' }));
    assert.equal(fs.existsSync(path.join(env.HOTM_CACHE_ROOT, 'hotm-build-cache-v1/.heavy-lock')), false);
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
});

test('image cold/import/export rotation preserves a good cache on command failure', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'hotm-image-cache-test-'));
  const helper = path.resolve('scripts/ci/build-cache.mjs');
  try {
    fs.mkdirSync(path.join(fixture, 'bin'));
    fs.writeFileSync(path.join(fixture, 'bin/git'), '#!/bin/sh\ncase "$*" in *show-toplevel*) printf "%s\\n" "$HOTM_FIXTURE";; *) printf "test-source\\n";; esac\n', { mode: 0o755 });
    fs.writeFileSync(path.join(fixture, 'bin/npm'), '#!/bin/sh\nprintf "10.0.0\\n"\n', { mode: 0o755 });
    const fake = path.join(fixture, 'build.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs'; import path from 'node:path';
const args = process.argv.slice(2); fs.writeFileSync('args.json', JSON.stringify(args));
const i = args.indexOf('--cache-to');
if (i >= 0) { const dest = args[i+1].match(/dest=([^,]+)/)[1]; fs.mkdirSync(dest, { recursive:true }); fs.writeFileSync(path.join(dest,'index.json'), process.env.HOTM_TEST_BUILD_FAIL ? 'bad' : 'good'); }
console.log('#1 CACHED'); console.log('#2 DONE 0.1s'); process.exit(process.env.HOTM_TEST_BUILD_FAIL ? 8 : 0);`);
    const env = { ...process.env, CI: '', GITHUB_EVENT_NAME: '', HOTM_CACHE_COLD: '', HOTM_FIXTURE: fixture, HOTM_CACHE_ROOT: path.join(fixture, 'cache'), PATH: path.join(fixture, 'bin') + path.delimiter + process.env.PATH };
    const run = extra => spawnSync(process.execPath, [helper, 'image', 'ui', '--', process.execPath, fake, '.'], { cwd: fixture, env: { ...env, ...extra }, encoding: 'utf8' });
    assert.equal(run({}).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fixture,'args.json'))).includes('--cache-from'), false);
    assert.equal(run({}).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fixture,'args.json'))).includes('--cache-from'), true);
    const root = path.join(env.HOTM_CACHE_ROOT, 'hotm-build-cache-v1');
    const key = fs.readdirSync(root).find(name => /^[a-f0-9]{64}$/.test(name));
    assert.equal(run({ HOTM_TEST_BUILD_FAIL: '1' }).status, 8);
    assert.equal(fs.readFileSync(path.join(root, key, 'layers/index.json'), 'utf8'), 'good');
    assert.equal(fs.existsSync(path.join(root, key, 'layers-next')), false);
    assert.equal(run({ HOTM_CACHE_COLD: '1' }).status, 0);
    const args = JSON.parse(fs.readFileSync(path.join(fixture,'args.json')));
    assert.equal(args.includes('--no-cache'), true); assert.equal(args.includes('--cache-from'), false);
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
});

// These fixtures run only fake child commands and fake tool probes. Fault injection
// stays in a subprocess preload; production code has no test-only failure switch.
function faultFixture(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotm-cache-fault-'));
  const helper = path.resolve('scripts/ci/build-cache.mjs');
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.mkdirSync(path.join(dir, 'ui/src-tauri'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'ui/package.json'), '{}');
    fs.writeFileSync(path.join(dir, 'ui/src-tauri/Cargo.lock'), 'locked');
    for (const name of ['git', 'npm', 'rustc', 'cargo', 'cc', 'pkg-config', 'xcrun']) {
      fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/sh
if [ "$HOTM_FAIL_PROBE" = "${name}" ]; then exit 9; fi
case "$*" in *show-toplevel*) printf '%s\\n' "$HOTM_FIXTURE";; *) printf 'fixture-version\\n';; esac
`, { mode: 0o755 });
    }
    const fake = path.join(dir, 'child.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs'; import path from 'node:path';
fs.appendFileSync('runs', 'x');
fs.writeFileSync('child-env.json', JSON.stringify({ target:process.env.CARGO_TARGET_DIR, npm:process.env.npm_config_cache, jobs:process.env.CARGO_BUILD_JOBS, wrapper:process.env.RUSTC_WRAPPER }));
const args = process.argv.slice(2); fs.writeFileSync('args.json', JSON.stringify(args));
if (process.env.FIX_BUNDLE) {
  const bundle=path.join(process.env.CARGO_TARGET_DIR, process.env.CARGO_BUILD_TARGET || '', 'release/bundle');
  fs.mkdirSync(bundle,{recursive:true}); fs.writeFileSync(path.join(bundle,'new.deb'),'fresh');
}
if (process.env.FIX_MUTATE_LOCK) fs.writeFileSync('ui/src-tauri/Cargo.lock','mutated');
const i=args.indexOf('--cache-to');
if (i >= 0 && !process.env.FIX_EXPORT_MISSING) {
  const dest=args[i+1].match(/dest=([^,]+)/)[1]; fs.mkdirSync(dest,{recursive:true});
  fs.writeFileSync(path.join(dest,'index.json'), process.env.FIX_LAYER || 'good');
  if (process.env.FIX_OVERSIZE) fs.writeFileSync(path.join(dest,'blob'), Buffer.alloc(2*1024*1024));
}
fs.writeFileSync('child-finished','yes'); process.exit(Number(process.env.FIX_EXIT || 0));`);
    const preload = path.join(dir, 'fault.mjs');
    fs.writeFileSync(preload, `import fs from 'node:fs'; import path from 'node:path';
const fail=()=>{const error=new Error('injected '+process.env.FIX_FAULT); error.code=process.env.FIX_FAULT==='metadata'?'EROFS':'ENOSPC'; throw error;};
const done=()=>fs.existsSync(path.join(process.env.HOTM_FIXTURE,'child-finished'));
const write=fs.writeFileSync; fs.writeFileSync=function(file,...args){
  if (done() && process.env.FIX_FAULT==='metadata' && /identity\\.json\\.\\d+\\.next$/.test(String(file))) fail();
  if (done() && process.env.FIX_FAULT==='receipt' && String(file).includes('/test-results/build-cache/')) fail();
  return write.call(this,file,...args);
};
const read=fs.readFileSync; fs.readFileSync=function(file,...args){if(process.env.FIX_FAULT==='os-probe' && String(file)==='/etc/os-release') fail(); return read.call(this,file,...args);};
const list=fs.readdirSync; fs.readdirSync=function(file,...args){if(done() && process.env.FIX_FAULT==='trim' && String(file).endsWith('/hotm-build-cache-v1')) fail(); return list.call(this,file,...args);};
const cp=fs.cpSync; fs.cpSync=function(...args){if(process.env.FIX_FAULT==='bundle-copy') fail(); return cp.apply(this,args);};
const rename=fs.renameSync; fs.renameSync=function(from,to,...args){
  if(process.env.FIX_FAULT==='rotation' && String(from).endsWith('/layers-next')) fail();
  if(process.env.FIX_FAULT==='bundle-rename' && !String(from).endsWith('-previous') && /\\.hotm-bundle-stage-[^/]+$/.test(String(from)) && String(to).endsWith('/bundle')) fail();
  return rename.call(this,from,to,...args);
};`);
    const env = { ...process.env, CI: '', GITHUB_EVENT_NAME: '', GITHUB_REF: '', HOTM_CACHE_COLD: '', HOTM_CACHE_MAX_BYTES: '', HOTM_FIXTURE: dir, HOTM_CACHE_ROOT: path.join(dir, 'cache'), PATH: path.join(dir, 'bin') + path.delimiter + process.env.PATH, NODE_OPTIONS: `--import=${preload}` };
    const run = (kind = 'npm', extra = {}) => {
      fs.rmSync(path.join(dir, 'child-finished'), { force: true });
      const out = path.join(dir, 'ui/test-results/build-cache');
      if (fs.existsSync(out)) for (const file of fs.readdirSync(out)) fs.rmSync(path.join(out, file));
      const result = spawnSync(process.execPath, [helper, kind, '--', process.execPath, fake, ...(kind === 'image' ? ['.'] : [])], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' });
      const files = fs.existsSync(out) ? fs.readdirSync(out) : [];
      return { ...result, receipt: files.length ? JSON.parse(fs.readFileSync(path.join(out, files[0]))) : null };
    };
    body({ dir, env, run, root: path.join(env.HOTM_CACHE_ROOT, 'hotm-build-cache-v1'), bundle: path.join(dir, 'ui/src-tauri/target/release/bundle') });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('Cargo execution filters share compilation identity while feature/target/profile selectors differ', () => {
  const args = filter => ['cargo', 'test', '--locked', '--features', 'a,b', '--target', 'triple', filter, '--', '--nocapture'];
  assert.deepEqual(compilationArgs(args('local_file_')), compilationArgs(args('native_')));
  for (const [from, to] of [['a,b','c'], ['triple','other'], ['--locked','--release']]) {
    assert.notDeepEqual(compilationArgs(args('native_').map(arg => arg === from ? to : arg)), compilationArgs(args('native_')));
  }
});

test('occupied optional lock preserves owner bytes and real child status on cold private storage', () => faultFixture(({dir, root, run}) => {
  const lock = path.join(root, '.heavy-lock'); fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock,'owner.json'),'another-writer');
  for (const code of [0, 7]) {
    const r = run('npm', { FIX_EXIT: String(code), RUSTC_WRAPPER: '/unused-wrapper' });
    assert.equal(r.status,code,r.stderr); assert.equal(r.receipt.lockOccupied,true);
    assert.equal(r.receipt.persistent,false); assert.equal(r.receipt.cold,true);
    const child=JSON.parse(fs.readFileSync(path.join(dir,'child-env.json')));
    assert.equal(child.npm.startsWith(root),false); assert.equal(child.wrapper,undefined);
    assert.equal(fs.readFileSync(path.join(lock,'owner.json'),'utf8'),'another-writer');
  }
  assert.equal(fs.readFileSync(path.join(dir,'runs'),'utf8'),'xx');
}));

test('tool/SDK/OS/git and malformed budget probes run cold and preserve actual command results', () => faultFixture(({run}) => {
  const failures = ['git','npm','rustc','cargo','cc',process.platform === 'darwin' ? 'xcrun' : 'pkg-config'].map(name=>({HOTM_FAIL_PROBE:name}));
  if (process.platform === 'linux') failures.push({FIX_FAULT:'os-probe'});
  failures.push({HOTM_CACHE_MAX_BYTES:'invalid'});
  for (const extra of failures) for (const code of [0, 6]) {
    const r=run('rust',{...extra,FIX_EXIT:String(code)});
    assert.equal(r.status,code,r.stderr); assert.equal(r.receipt.persistent,false);
    assert.equal(r.receipt.cold,true); assert.ok(r.receipt.probeError);
    assert.equal(r.receipt.accepted,code===0);
  }
}));

test('metadata, trim, export and rotation faults warn after successful images and preserve old layers', () => faultFixture(({run,root}) => {
  assert.equal(run('image').status,0);
  const key=fs.readdirSync(root).find(name=>/^[a-f0-9]{64}$/.test(name));
  const layers=path.join(root,key,'layers/index.json');
  const identity=path.join(root,key,'identity.json'); const original=fs.readFileSync(identity,'utf8');
  for (const extra of [{FIX_FAULT:'metadata'}, {FIX_FAULT:'trim'}, {FIX_EXPORT_MISSING:'1'}, {FIX_FAULT:'rotation'}, {FIX_OVERSIZE:'1',HOTM_CACHE_MAX_BYTES:String(1024**2)}]) {
    const r=run('image',{...extra,FIX_LAYER:'new'});
    assert.equal(r.status,0,r.stderr); assert.equal(r.receipt.accepted,true);
    assert.ok(r.receipt.bookkeepingError); assert.match(r.stderr,/warning/);
    assert.equal(fs.readFileSync(layers,'utf8'),'good');
    assert.equal(fs.readFileSync(identity,'utf8'),original);
  }
  const failed=run('image',{FIX_EXIT:'8',FIX_FAULT:'metadata'});
  assert.equal(failed.status,8); assert.equal(failed.receipt.accepted,false);
  assert.equal(fs.readFileSync(layers,'utf8'),'good');
}));

test('receipt write failure cannot change a successful or failed child status', () => faultFixture(({run}) => {
  for (const code of [0,7]) {
    const r=run('npm',{FIX_FAULT:'receipt',FIX_EXIT:String(code)});
    assert.equal(r.status,code,r.stderr); assert.match(r.stderr,/optional receipt warning/);
  }
}));

test('missing fresh Tauri output fails even with stale published or cached bundles', () => faultFixture(({run,bundle}) => {
  const good=run('tauri',{FIX_BUNDLE:'1'}); assert.equal(good.status,0,good.stderr);
  assert.equal(fs.readFileSync(path.join(bundle,'new.deb'),'utf8'),'fresh');
  const r=run('tauri'); assert.equal(r.status,1,r.stderr);
  assert.equal(r.receipt.exitCode,0); assert.equal(r.receipt.accepted,false);
  assert.match(r.stderr,/Required fresh bundle artifacts are missing/);
  assert.equal(fs.readFileSync(path.join(bundle,'new.deb'),'utf8'),'fresh');
}));

test('cold failed/missing builds never clear published bundles; copy and rename failures remain fatal', () => faultFixture(({run,bundle}) => {
  fs.mkdirSync(bundle,{recursive:true}); fs.writeFileSync(path.join(bundle,'old.deb'),'old');
  for (const extra of [{FIX_EXIT:'7'}, {}, {FIX_BUNDLE:'1',FIX_FAULT:'bundle-copy'}, {FIX_BUNDLE:'1',FIX_FAULT:'bundle-rename'}]) {
    const r=run('tauri',{HOTM_CACHE_COLD:'1',...extra});
    assert.equal(r.status,extra.FIX_EXIT ? 7 : 1,r.stderr); assert.equal(r.receipt.accepted,false);
    assert.equal(fs.readFileSync(path.join(bundle,'old.deb'),'utf8'),'old');
  }
  const fresh=run('tauri',{HOTM_CACHE_COLD:'1',FIX_BUNDLE:'1'});
  assert.equal(fresh.status,0,fresh.stderr); assert.equal(fresh.receipt.artifactsStaged,true);
  assert.equal(fs.existsSync(path.join(bundle,'old.deb')),false);
  assert.equal(fs.readFileSync(path.join(bundle,'new.deb'),'utf8'),'fresh');
}));

test('required publication lock is preserved and fresh child still runs before staging rejects contention', () => faultFixture(({dir,run,bundle}) => {
  const lock=path.join(path.dirname(bundle),'.hotm-bundle-output.lock'); fs.mkdirSync(lock,{recursive:true});
  fs.writeFileSync(path.join(lock,'owner'),'other-publisher');
  const r=run('tauri',{HOTM_CACHE_COLD:'1',FIX_BUNDLE:'1'});
  assert.equal(r.status,1); assert.equal(r.receipt.exitCode,0); assert.equal(r.receipt.accepted,false);
  assert.equal(fs.readFileSync(path.join(dir,'runs'),'utf8'),'x');
  assert.equal(fs.readFileSync(path.join(lock,'owner'),'utf8'),'other-publisher');
}));

test('native lock mutation rejects acceptance and inherited job bounds are preserved', () => faultFixture(({dir,run}) => {
  for (const jobs of ['1','8']) {
    const r=run('rust',{CARGO_BUILD_JOBS:jobs}); assert.equal(r.status,0,r.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'child-env.json'))).jobs,jobs);
  }
  const r=run('rust',{FIX_MUTATE_LOCK:'1'});
  assert.equal(r.status,1); assert.equal(r.receipt.accepted,false); assert.match(r.stderr,/Cargo.lock changed/);
}));


test('optional bookkeeping failure after fresh Tauri staging preserves successful required artifacts', () => faultFixture(({run,bundle}) => {
  const r=run('tauri',{FIX_BUNDLE:'1',FIX_FAULT:'metadata'});
  assert.equal(r.status,0,r.stderr); assert.equal(r.receipt.artifactsStaged,true);
  assert.equal(r.receipt.accepted,true); assert.ok(r.receipt.bookkeepingError);
  assert.equal(fs.readFileSync(path.join(bundle,'new.deb'),'utf8'),'fresh');
}));

test('explicit cross target bundles retain their existing target-specific output location', () => faultFixture(({dir,run}) => {
  const r=run('tauri',{FIX_BUNDLE:'1',CARGO_BUILD_TARGET:'fixture-triple'});
  assert.equal(r.status,0,r.stderr); assert.equal(r.receipt.artifactsStaged,true);
  assert.equal(fs.readFileSync(path.join(dir,'ui/src-tauri/target/fixture-triple/release/bundle/new.deb'),'utf8'),'fresh');
}));
