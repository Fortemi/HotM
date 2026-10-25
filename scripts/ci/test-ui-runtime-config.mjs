import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
const entrypoint = fileURLToPath(new URL('../../docker/ui/entrypoint.sh', import.meta.url));

test('runtime config preserves public strings as data without executing them', () => {
  const value = 'https://example.test/";window.injected=true;//\\\n\r\t\x01';
  const result = spawnSync('/bin/sh', [entrypoint], {
    encoding: 'utf8', timeout: 5000,
    env: { PATH: '/usr/bin:/bin', VITE_UI_MODE: 'static', VITE_API_BASE_URL: value },
  });
  assert.equal(result.status, 0, result.stderr);
  const context = { window: {} };
  runInNewContext(readFileSync('/tmp/hotm-ui/env-config.js', 'utf8'), context, { timeout: 1000 });
  assert.equal(context.window.__RUNTIME_CONFIG__.VITE_API_BASE_URL, value);
  assert.equal(context.window.__RUNTIME_CONFIG__.VITE_UI_MODE, 'static');
  assert.equal(context.window.injected, undefined);
});

test('invalid runtime modes fail before serving configuration', () => {
  const result = spawnSync('/bin/sh', [entrypoint], {
    encoding: 'utf8', timeout: 5000,
    env: { PATH: '/usr/bin:/bin', VITE_UI_MODE: 'static";bad()' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid UI mode/);
});
