#!/usr/bin/env node
// Downloads and compiler artifacts are accelerators; every command still runs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const hash = value => crypto.createHash('sha256').update(value).digest('hex');
export function trusted(env) {
  if (env.GITHUB_EVENT_NAME || env.CI) {
    return ['push', 'create', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) &&
      (env.GITHUB_REF === 'refs/heads/main' || /^refs\/tags\/v\d{4}\.\d{1,2}\.\d+$/.test(env.GITHUB_REF || ''));
  }
  return true; // Local use still requires an explicitly owned root.
}
export const identityKey = identity => hash(JSON.stringify(identity));
export function observe(line, counts) {
  try {
    const data = JSON.parse(line);
    if (data.reason === 'compiler-artifact') {
      counts.cargoRecords++;
      counts[data.fresh ? 'cargoFresh' : 'cargoCompiled']++;
    }
  } catch { /* Other command output is not Cargo JSON. */ }
  if (/^\s*Fresh \S/.test(line)) counts.cargoFreshVerbose++;
  if (/^\s*Compiling \S/.test(line)) counts.cargoCompiledVerbose++;
  if (/npm http .*\(cache hit\)/.test(line)) counts.npmHit++;
  if (/npm http .*\(cache miss\)/.test(line)) counts.npmMiss++;
  if (/npm http .*\(cache revalidated\)/.test(line)) counts.npmRevalidated++;
  if (/^#\d+ CACHED\s*$/.test(line)) counts.buildkitCached++;
  if (/^#\d+ DONE(?:\s|$)/.test(line)) counts.buildkitDone++;
}
function tool(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function bytes(dir) {
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink()) return 0;
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(dir).reduce((sum, name) => sum + bytes(path.join(dir, name)), 0);
}
export function trim(root, limit, keep = null) {
  const entries = fs.readdirSync(root).filter(name => /^[a-f0-9]{64}$/.test(name)).map(name => {
    const dir = path.join(root, name);
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe cache entry');
    return { dir, size: bytes(dir), mtime: stat.mtimeMs };
  }).sort((a, b) => a.mtime - b.mtime);
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  for (const entry of entries) {
    if (total <= limit) break;
    if (entry.dir === keep) continue;
    fs.rmSync(entry.dir, { recursive: true });
    total -= entry.size;
  }
  return total;
}
// Cargo test filters affect execution only; retain all compilation selectors.
export function compilationArgs(command) {
  if (path.basename(command[0]) !== 'cargo' || command[1] !== 'test') return command;
  const keyed = command.slice(0, 2);
  const takesValue = new Set(['--features', '-F', '--target', '--profile', '--package', '-p', '--exclude', '--manifest-path', '--config', '--target-dir', '--test', '--bin', '--example', '--bench', '--message-format', '--color', '--jobs', '-j']);
  for (let i = 2; i < command.length && command[i] !== '--'; i++) {
    const arg = command[i];
    if (arg.startsWith('-')) {
      keyed.push(arg);
      if (takesValue.has(arg) && i + 1 < command.length) keyed.push(command[++i]);
    }
    // Positional Cargo test filters select execution, not compiled artifacts.
  }
  return keyed;
}
function checkoutFrom(cwd) {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git')) || fs.existsSync(path.join(dir, 'ui/package.json'))) return dir;
    if (path.dirname(dir) === dir) return cwd;
  }
}
function hasArtifact(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).some(item =>
    item.isFile() || (item.isDirectory() && hasArtifact(path.join(dir, item.name))));
}
// Required output publication has its own checkout lock, independent of optional cache locks.
// Readers use the published path only after this helper succeeds. On rename failure restore it.
export function stageBundle(source, destination) {
  if (!fs.existsSync(source) || !hasArtifact(source)) throw new Error('Required fresh bundle artifacts are missing');
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true });
  const lock = path.join(parent, '.hotm-bundle-output.lock');
  fs.mkdirSync(lock); // Busy/stale output lock is a required publication failure; never reclaim it.
  let stage, previous, moved = false, published = false;
  try {
    stage = fs.mkdtempSync(path.join(parent, '.hotm-bundle-stage-'));
    fs.cpSync(source, stage, { recursive: true, verbatimSymlinks: true });
    if (!hasArtifact(stage)) throw new Error('Required staged bundle artifacts are missing');
    previous = path.join(stage, '..', path.basename(stage) + '-previous');
    if (fs.existsSync(destination)) { fs.renameSync(destination, previous); moved = true; }
    try { fs.renameSync(stage, destination); stage = null; published = true; }
    catch (error) { if (moved) { fs.renameSync(previous, destination); moved = false; } throw error; }
  } finally {
    // Cleanup is optional after publication; it must not mask required copy/rename failures.
    for (const dir of [stage, published && moved ? previous : null, lock]) {
      if (dir) try { fs.rmSync(dir, { recursive: true, force: true }); }
      catch (error) { console.error(`hotm-cache: bundle cleanup warning: ${error.message}`); }
    }
  }
}
function atomicMetadata(file, value) {
  const next = `${file}.${process.pid}.next`;
  try { fs.writeFileSync(next, value); fs.renameSync(next, file); }
  finally { try { fs.rmSync(next, { force: true }); } catch { /* Optional orphan only. */ } }
}
function rotateLayers(entry) {
  const current = path.join(entry, 'layers'), next = path.join(entry, 'layers-next'), previous = path.join(entry, 'layers-prev');
  // Retain a recoverable previous generation across the two directory renames.
  fs.rmSync(previous, { recursive: true, force: true });
  let moved = false;
  if (fs.existsSync(current)) { fs.renameSync(current, previous); moved = true; }
  try { fs.renameSync(next, current); }
  catch (error) { if (moved) fs.renameSync(previous, current); throw error; }
  // Keep previous until the next successful export transaction.
}
export async function main(argv = process.argv.slice(2), env = process.env) {
  const split = argv.indexOf('--');
  if (split < 1) throw new Error('Usage: node build-cache.mjs npm|rust|tauri|image [scope] -- command args...');
  const [kind, scope = 'default'] = argv.slice(0, split);
  if (!['npm', 'rust', 'tauri', 'image'].includes(kind)) throw new Error('Unknown cache kind');
  let command = argv.slice(split + 1);
  if (!command.length) throw new Error('Command required');
  const cwd = process.cwd();
  let repo = checkoutFrom(cwd), source = null, identity = null, key = null, probeError;
  let lockBefore;
  try { lockBefore = fs.existsSync(path.join(repo, 'ui/src-tauri/Cargo.lock')) ? hash(fs.readFileSync(path.join(repo, 'ui/src-tauri/Cargo.lock'))) : 'absent'; }
  catch (error) { probeError = error.message; }
  const read = file => fs.existsSync(path.join(repo, file)) ? hash(fs.readFileSync(path.join(repo, file))) : 'absent';
  const native = kind === 'rust' || kind === 'tauri';
  const limit = Number(env.HOTM_CACHE_MAX_BYTES || 20 * 1024 ** 3);
  try {
    if (probeError) throw new Error(probeError);
    repo = tool('git', ['rev-parse', '--show-toplevel'], cwd);
    source = tool('git', ['rev-parse', 'HEAD'], repo);
    if (!Number.isSafeInteger(limit) || limit < 1024 ** 2) throw new Error('Invalid HOTM_CACHE_MAX_BYTES');
    identity = {
      version: 1, kind, scope, platform: process.platform, arch: process.arch,
      os: process.platform === 'linux' ? fs.readFileSync('/etc/os-release', 'utf8') : os.release(),
      node: process.version, npm: tool('npm', ['--version'], cwd),
      environmentId: env.HOTM_CACHE_ENVIRONMENT_ID || 'unversioned-host',
      npmLock: read('ui/package-lock.json'), npmManifest: read('ui/package.json'),
      ...(native ? {
        rustc: tool('rustc', ['-vV'], cwd), cargo: tool('cargo', ['--version'], cwd),
        compiler: tool(env.CC || 'cc', ['--version'], cwd),
        sdk: process.platform === 'darwin' ? tool('xcrun', ['--show-sdk-path', '--show-sdk-version'], cwd) : tool('pkg-config', ['--modversion', 'gtk+-3.0', 'webkit2gtk-4.1', 'openssl'], cwd),
        target: env.CARGO_BUILD_TARGET || 'host', profile: kind === 'tauri' ? 'release' : 'test',
        // Compilation identity retains feature/default-feature/profile/target flags; test filters are execution-only.
        args: compilationArgs(command), lock: read('ui/src-tauri/Cargo.lock'), manifest: read('ui/src-tauri/Cargo.toml'),
        tauri: read('ui/src-tauri/tauri.conf.json'), sidecar: read('release/sidecar-provenance.json'),
        config: read('.cargo/config.toml') + read('ui/.cargo/config.toml') + read('ui/src-tauri/.cargo/config.toml') + read('.cargo/config') + read('ui/src-tauri/.cargo/config'),
        cargoHomeConfig: ['config', 'config.toml'].map(name => {
          const file = path.join(env.CARGO_HOME || path.join(os.homedir(), '.cargo'), name);
          return fs.existsSync(file) ? hash(fs.readFileSync(file)) : 'absent';
        }),
        platformConfig: ['linux', 'macos', 'windows'].map(name => read(`ui/src-tauri/tauri.${name}.conf.json`)),
        rustEnvironment: Object.fromEntries(Object.entries(env).filter(([key]) => /^(RUST|CARGO_PROFILE_|CARGO_ENCODED_|CARGO_BUILD_RUSTFLAGS|CC$|CXX$|CFLAGS$|CXXFLAGS$|MACOSX_DEPLOYMENT_TARGET$|SDKROOT$|TAURI_CONFIG$)/.test(key)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, hash(value)]))
      } : {}),
      ...(kind === 'image' ? { imagePlatform: command.includes('--platform') ? command[command.indexOf('--platform') + 1].split(',').sort().join(',') : 'host', dockerfile: read(scope === 'bundle' ? 'docker/bundle/Dockerfile' : 'docker/ui/Dockerfile') } : {})
    };
    key = identityKey(identity);
  } catch (error) {
    probeError = error.message; identity = null; key = null;
    console.error(`hotm-cache: identity probe failed; cold command: ${error.code || error.message}`);
  }
  const counts = { cargoRecords: 0, cargoFresh: 0, cargoCompiled: 0, cargoFreshVerbose: 0, cargoCompiledVerbose: 0, npmHit: 0, npmMiss: 0, npmRevalidated: 0, buildkitCached: 0, buildkitDone: 0 };
  // Inherit CI/macOS/operator concurrency. The local bounded runner supplies jobs=1.
  const childEnv = { ...env };
  let cold = env.HOTM_CACHE_COLD === '1' || !trusted(env) || !!probeError;
  // Untrusted jobs never inherit external target/compiler/download caches.
  if (cold) {
    delete childEnv.RUSTC_WRAPPER;
    delete childEnv.RUSTC_WORKSPACE_WRAPPER;
  }
  let root, entry, lock, temporary, available = false, persistent = false, lockHeld = false;
  const started = performance.now();
  const receipt = { schema: 'hotm.build-cache.v1', source, kind, scope, key, identity, cold, counts, ...(probeError ? { probeError } : {}) };
  try {
    if (!cold) {
      try {
        root = path.resolve(env.HOTM_CACHE_ROOT || path.join(repo, '.hotm-cache'), 'hotm-build-cache-v1');
        fs.mkdirSync(root, { recursive: true, mode: 0o700 });
        if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Cache root is a symlink');
        lock = path.join(root, '.heavy-lock');
        // No PID-based reclaim: container PIDs do not establish host ownership.
        fs.mkdirSync(lock);
        lockHeld = true;
        fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, host: os.hostname(), started: new Date().toISOString() }));
        entry = path.join(root, key);
        trim(root, limit, entry);
        available = fs.existsSync(path.join(entry, 'identity.json'));
        if (available && fs.readFileSync(path.join(entry, 'identity.json'), 'utf8') !== JSON.stringify(identity)) throw new Error('Cache identity mismatch');
        fs.mkdirSync(entry, { recursive: true });
        if (kind === 'image') {
          const previous = path.join(entry, 'layers-prev');
          if (!fs.existsSync(path.join(entry, 'layers')) && fs.existsSync(previous)) fs.renameSync(previous, path.join(entry, 'layers'));
          fs.rmSync(path.join(entry, 'layers-next'), { recursive: true, force: true });
        }
        persistent = true;
      } catch (error) {
        if (!lockHeld && error.code === 'EEXIST') receipt.lockOccupied = true;
        console.error(`hotm-cache: storage unavailable; cold command: ${error.code || error.message}`);
        entry = null;
        cold = true; receipt.cold = true;
      }
    }
    if (!entry) {
      temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'hotm-build-cache-'));
      entry = temporary;
    }
    if (cold) { delete childEnv.RUSTC_WRAPPER; delete childEnv.RUSTC_WORKSPACE_WRAPPER; }
    let target = path.join(entry, 'target');
    const option = name => command.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1) || (command.includes(name) ? command[command.indexOf(name) + 1] : null);
    const bundlePath = path.join(option('--target') || env.CARGO_BUILD_TARGET || '', option('--profile') || (command.includes('--debug') ? 'debug' : 'release'), 'bundle');
    if (kind === 'npm' || kind === 'tauri') {
      childEnv.npm_config_cache = path.join(entry, 'npm');
      childEnv.npm_config_prefer_offline = 'true';
      childEnv.npm_config_loglevel = 'http';
    }
    if (native) {
      childEnv.CARGO_TARGET_DIR = target;
      // Keep existing Cargo registry/toolchain homes; never cache credentials.
      childEnv.CARGO_INCREMENTAL = '0';
      childEnv.CARGO_TERM_VERBOSE = 'true';
    }
    if (kind === 'tauri') {
      // Do not let a previous packaging result satisfy downstream artifact lookup.
      // entry is private temporary storage or protected by our held root lock.
      // Never touch the repository output before a successful fresh build.
      try { fs.rmSync(path.join(target, bundlePath), { recursive: true, force: true }); }
      catch (error) {
        console.error(`hotm-cache: packaging cache unavailable; cold command: ${error.message}`);
        temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'hotm-build-cache-'));
        target = path.join(temporary, 'target');
        childEnv.CARGO_TARGET_DIR = target;
        childEnv.npm_config_cache = path.join(temporary, 'npm');
        delete childEnv.RUSTC_WRAPPER; delete childEnv.RUSTC_WORKSPACE_WRAPPER;
        persistent = false; cold = true; receipt.cold = true;
      }
    }
    if (kind === 'image') {
      const last = command.pop();
      command.push('--progress=plain');
      if (cold) command.push('--no-cache');
      if (!cold && persistent) {
        if (fs.existsSync(path.join(entry, 'layers/index.json'))) command.push('--cache-from', `type=local,src=${entry}/layers`);
        command.push('--cache-to', `type=local,dest=${entry}/layers-next,mode=max,ignore-error=true`);
      }
      command.push(last);
    }
    console.error(`hotm-cache: ${JSON.stringify({ kind, key, persistent, entryPresent: available, cold, actualReuse: 'see observed command records' })}`);
    const commandStarted = performance.now();
    const status = await new Promise((resolve, reject) => {
      const child = spawn(command[0], command.slice(1), { cwd, env: childEnv, detached: process.platform !== 'win32', stdio: ['inherit', 'pipe', 'pipe'] });
      const handlers = ['SIGTERM', 'SIGINT', 'SIGHUP'].map(signal => {
        const handler = () => {
          try {
            if (process.platform === 'win32') child.kill(signal);
            else process.kill(-child.pid, signal);
          } catch (error) { if (error.code !== 'ESRCH') throw error; }
        };
        process.on(signal, handler);
        return [signal, handler];
      });
      for (const [stream, destination] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
        let pending = '';
        stream.setEncoding('utf8');
        stream.on('data', data => {
          destination.write(data);
          pending += data;
          const lines = pending.split(/\r?\n/);
          pending = lines.pop();
          for (const line of lines) observe(line, counts);
          if (pending.length > 1024 * 1024) pending = ''; // Bound parser memory.
        });
        stream.on('end', () => observe(pending, counts));
      }
      child.on('error', reject);
      child.on('close', code => {
        for (const [signal, handler] of handlers) process.removeListener(signal, handler);
        resolve(code ?? 1);
      });
    });
    receipt.commandSeconds = (performance.now() - commandStarted) / 1000;
    receipt.exitCode = status;
    if (native && lockBefore !== undefined && lockBefore !== read('ui/src-tauri/Cargo.lock')) throw new Error('Cargo.lock changed during command; validation is not accepted');
    if (status === 0 && kind === 'tauri') {
      stageBundle(path.join(target, bundlePath), path.join(repo, 'ui/src-tauri/target', bundlePath));
      receipt.artifactsStaged = true;
    }
    if (persistent) {
      try {
        if (kind === 'image' && status === 0 && !fs.existsSync(path.join(entry, 'layers-next/index.json'))) {
          throw new Error('Optional BuildKit cache export unavailable; previous layers preserved');
        }
        receipt.retainedBytes = trim(root, limit, entry);
        if (receipt.retainedBytes > limit) throw new Error('Optional cache exceeds retention budget; previous layers preserved');
        atomicMetadata(path.join(entry, 'identity.json'), JSON.stringify(identity));
        fs.utimesSync(entry, new Date(), new Date());
        if (kind === 'image' && status === 0) rotateLayers(entry);
      } catch (error) {
        receipt.bookkeepingError = error.message;
        console.error(`hotm-cache: optional bookkeeping warning: ${error.message}`);
      }
      try { fs.rmSync(path.join(entry, 'layers-next'), { recursive: true, force: true }); }
      catch (error) { console.error(`hotm-cache: optional export cleanup warning: ${error.message}`); }
    }
    receipt.helperCompleted = true;
    return status;
  } catch (error) {
    receipt.helperError = error.message;
    throw error;
  } finally {
    receipt.persistent = persistent;
    receipt.entryPresent = available; // Presence is never labelled a build/cache hit.
    receipt.elapsedSeconds = (performance.now() - started) / 1000;
    receipt.accepted = receipt.helperCompleted === true && receipt.exitCode === 0;
    receipt.error = receipt.helperError || (receipt.exitCode === undefined ? 'command-not-completed' : null);
    receipt.cargoTelemetry = counts.cargoRecords ? 'json-artifact-messages' : counts.cargoFreshVerbose + counts.cargoCompiledVerbose ? 'verbose-lines' : 'unavailable';
    try {
      const out = path.join(repo, 'ui/test-results/build-cache');
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, `${Date.now()}-${process.pid}-${kind}.json`), JSON.stringify(receipt, null, 2));
    } catch (error) {
      console.error(`hotm-cache: optional receipt warning: ${error.message}`);
    } finally {
      for (const dir of [temporary, lockHeld ? lock : null]) {
        if (dir) try { fs.rmSync(dir, { recursive: true, force: true }); }
        catch (error) { console.error(`hotm-cache: optional cleanup warning: ${error.message}`); }
      }
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }).catch(error => { console.error(`hotm-cache: ${error.message}`); process.exitCode = 1; });
}
