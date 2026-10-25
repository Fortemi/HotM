import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const dockerfile = readFileSync(resolve(process.cwd(), '../docker/ui/Dockerfile'), 'utf8');
const nginx = readFileSync(resolve(process.cwd(), '../docker/ui/nginx.conf'), 'utf8');
const entrypoint = readFileSync(resolve(process.cwd(), '../docker/ui/entrypoint.sh'), 'utf8');

describe('static UI container contract', () => {
  it('pins verified bases and serves as an unprivileged 8080 process', () => {
    expect(dockerfile).toContain('node:22.23.4-bookworm-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d');
    expect(dockerfile).toContain('nginx/nginx-unprivileged:stable-alpine@sha256:517607ae849a46afbd400616a783e4ead0290f52d20ccc0618ccea1a49362474');
    expect(dockerfile).toContain('EXPOSE 8080');
    expect(nginx).toContain('listen 8080;');
    expect(entrypoint).toContain('/tmp/hotm-ui/env-config.js');
    expect(entrypoint).toContain('VITE_UI_MODE');
  });
});
