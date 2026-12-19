import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');
const read = (path) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const nativeIds = new Set();
const releases = new Set();
for (const [name, pkg, host] of [
  ['listener', 'frontend', 'syra.fm'],
  ['studio', 'studio', 'studio.syra.fm'],
]) {
  const manifest = read(`bloom/${name}/bloom.json`);
  const { app, config } = manifest;
  const [major, minor, patch] = app.version.split('.').map(Number);
  assert.equal(app.build, major * 1000000 + minor * 1000 + patch);
  assert.equal(app.url, `https://${host}`);
  assert.deepEqual(app.links, [host]);
  assert.equal(config.api.release, 'https://api.syra.fm/api');
  assert.ok(
    config.clientId.release && config.clientId.release !== config.clientId.debug,
    'Missing release identity',
  );
  if (process.env.SYRA_OXY_CLIENT_ID !== undefined) {
    assert.ok(
      process.env.SYRA_OXY_CLIENT_ID === config.clientId.release,
      'Unexpected production application ID',
    );
  }
  nativeIds.add(app.id);
  releases.add(config.clientId.release);
  const project = read(`packages/${pkg}/package.json`);
  for (const dep of Object.keys({ ...project.dependencies, ...project.devDependencies })) {
    assert.doesNotMatch(dep, /^(?:expo|react)(?:-|$)/);
  }
  assert.ok(!existsSync(resolve(root, 'packages', pkg, 'app', '_layout.tsx')));
  assert.ok(readdirSync(resolve(root, 'bloom', name, 'app')).includes('index.bloom'));
}
assert.equal(nativeIds.size, 2);
assert.equal(releases.size, 1);
console.log('Verified both standalone Bloom clients and production identities.');
