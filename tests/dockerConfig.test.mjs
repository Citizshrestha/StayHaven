import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (relPath) => fs.readFileSync(path.join(repoRoot, relPath), 'utf8');

test('deployment checklist stops rollout when the API is not ready', () => {
  const checklist = read('docs/09-devops/production-deployment-checklist.md');
  assert.match(checklist, /curl -f\S* https:\/\/api\.stayhaven\.com\/health\/ready \|\| exit 1/);
});

test('Docker configuration files exist in expected locations', () => {
  for (const relPath of [
    '.dockerignore',
    '.env.example.docker',
    'docker-compose.yml',
    'docker-compose.dev.yml',
    'docker-compose.prod.yml',
    'backend/Dockerfile',
    'backend/.dockerignore',
    'frontend/Dockerfile',
    'frontend/nginx.conf',
  ]) {
    assert.equal(fs.existsSync(path.join(repoRoot, relPath)), true, `Missing ${relPath}`);
  }
});

test('dockerignore files exclude local secrets, dependencies, and git metadata', () => {
  for (const relPath of ['.dockerignore', 'backend/.dockerignore']) {
    const content = read(relPath);
    for (const required of ['node_modules', '.env', '.env.*', '.git']) {
      assert.match(content, new RegExp(`^${required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'), `${relPath} must ignore ${required}`);
    }
  }
});

test('backend Dockerfile supports multi-stage dev/prod with non-root user and healthcheck', () => {
  const dockerfile = read('backend/Dockerfile');
  assert.match(dockerfile, /^FROM node:22-bookworm-slim AS base/m);
  assert.match(dockerfile, /^FROM base AS development/m);
  assert.match(dockerfile, /^FROM base AS production/m);
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /\/health\/ready/);
  assert.match(dockerfile, /^CMD \["node", "server\.js"\]$/m);
});

test('frontend Dockerfile builds via root Vite config and serves via Nginx with healthcheck', () => {
  const dockerfile = read('frontend/Dockerfile');
  assert.match(dockerfile, /^FROM node:22-bookworm-slim AS base/m);
  assert.match(dockerfile, /^FROM base AS builder/m);
  assert.match(dockerfile, /^FROM nginx:1\.27-alpine AS production/m);
  assert.match(dockerfile, /COPY vite\.config\.js/);
  assert.match(dockerfile, /COPY config \.\/config/);
  assert.match(dockerfile, /COPY frontend \.\/frontend/);
  assert.match(dockerfile, /ARG VITE_API_BASE_URL/);
  assert.match(dockerfile, /ARG ALLOW_LOCAL_API_IN_PROD_BUILD=false/);
  assert.match(dockerfile, /RUN npm run build && node config\/renderNginx\.mjs/);
  assert.match(dockerfile, /COPY --from=builder \/app\/default\.conf\.template \/etc\/nginx\/templates\/default\.conf\.template/);
  assert.match(dockerfile, /COPY --from=builder \/app\/dist \/usr\/share\/nginx\/html/);
  assert.match(dockerfile, /\/nginx-health/);
});

test('frontend nginx config supports SPA fallback, API/WebSocket proxying, and security headers', () => {
  const nginx = read('frontend/nginx.conf');
  assert.match(nginx, /client_max_body_size 50m;/);
  assert.match(nginx, /location \^~ \/api\//);
  assert.match(nginx, /location \^~ \/socket\.io\//);
  assert.match(nginx, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.match(nginx, /try_files \$uri \$uri\/ \/index\.html;/);
  assert.match(nginx, /X-Content-Type-Options "nosniff"/);
  assert.match(nginx, /X-Frame-Options "DENY"/);
  assert.match(nginx, /location = \/nginx-health/);
});

test('production compose enforces required secrets and disables sandbox build overrides', () => {
  const prod = read('docker-compose.prod.yml');
  for (const required of [
    'NODE_ENV: production',
    'MONGO_INITDB_ROOT_USERNAME: ${MONGO_ROOT_USERNAME:?',
    'MONGO_INITDB_ROOT_PASSWORD: ${MONGO_ROOT_PASSWORD:?',
    'MONGODB_URI: ${MONGODB_URI:?',
    'CLIENT_URL: ${CLIENT_URL:?',
    'JWT_SECRET: ${JWT_SECRET:?',
    'JWT_ACCESS_SECRET: ${JWT_ACCESS_SECRET:?',
    'JWT_REFRESH_SECRET: ${JWT_REFRESH_SECRET:?',
    'VITE_API_BASE_URL: ${VITE_API_BASE_URL:?',
    'ALLOW_LOCAL_API_IN_PROD_BUILD: "false"',
  ]) {
    assert.ok(prod.includes(required), `docker-compose.prod.yml must contain: ${required}`);
  }
});

test('Redis stays on the Compose network without publishing a host port', () => {
  for (const relPath of ['docker-compose.yml', 'docker-compose.dev.yml', 'docker-compose.prod.yml']) {
    const compose = read(relPath);
    const redis = compose.split(/^  (?=\S)/m).find((section) => section.startsWith('redis:'));
    assert.ok(redis, `${relPath}: missing Redis service`);
    assert.doesNotMatch(redis, /^    ports\s*:/m, `${relPath}: Redis must stay private`);
    if (relPath === 'docker-compose.prod.yml') {
      assert.match(redis, /user default off/);
      assert.match(redis, /~rl:\* -@all/);
      assert.match(redis, /REDISCLI_AUTH=.*--user stayhaven ping/);
      assert.doesNotMatch(redis, /stayhaven-prod-network/);
      assert.match(compose, /rate-limit:\s+internal: true/);
      assert.ok(compose.includes('REDIS_URL: ${REDIS_URL:-redis://stayhaven@redis:6379}'));
      continue;
    }
    assert.ok(compose.includes('REDIS_URL: ${REDIS_URL:-redis://redis:6379}'), `${relPath}: use internal Redis by default`);
  }
});

// A7: the bundled MongoDB is a single-node replica set with authentication,
// so payments, check-in and refunds can use transactions. The API only
// starts once it is a writable primary.
test('every compose file runs the bundled MongoDB as an authenticated replica set', () => {
  for (const relPath of ['docker-compose.yml', 'docker-compose.dev.yml', 'docker-compose.prod.yml']) {
    const compose = read(relPath);
    assert.ok(compose.includes('entrypoint: ["bash", "/docker/mongo/replica-entrypoint.sh"]'), `${relPath}: key-file entrypoint`);
    assert.ok(compose.includes('command: ["mongod", "--replSet", "rs0", "--bind_ip_all", "--keyFile", "/data/configdb/replica.key"]'), `${relPath}: replica set with key file`);
    assert.ok(compose.includes('- ./docker/mongo:/docker/mongo:ro'), `${relPath}: scripts mounted read-only`);
    assert.ok(compose.includes('/docker/mongo/replica-health.js'), `${relPath}: healthcheck initiates and waits for a primary`);
    assert.ok(compose.includes('--authenticationDatabase admin'), `${relPath}: healthcheck authenticates`);
    assert.match(compose, /backend:[\s\S]*depends_on:[\s\S]*mongodb:[\s\S]*condition: service_healthy/, `${relPath}: API waits for a healthy database`);
  }
  for (const relPath of ['docker-compose.yml', 'docker-compose.dev.yml']) {
    const compose = read(relPath);
    assert.ok(compose.includes('MONGODB_URI: ${MONGODB_URI:-mongodb://'), `${relPath}: an external MONGODB_URI still wins`);
    assert.ok(compose.includes('@mongodb:27017/${DB_NAME:-stayhaven_dev}?authSource=admin&replicaSet=rs0}'), `${relPath}: bundled URI names the replica set`);
  }
  const entry = read('docker/mongo/replica-entrypoint.sh');
  assert.match(entry, /chmod 400 "\$KEYFILE"/);
  assert.match(entry, /exec docker-entrypoint\.sh "\$@"/);
  const health = read('docker/mongo/replica-health.js');
  assert.match(health, /rs\.initiate\(/);
  assert.match(health, /isWritablePrimary\) quit\(1\)/);
});
