// Build the two fixture clients from clean copies. The checked-in app manifests and
// the normal development and release outputs must never contain the loopback override.
import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const api = 'http://localhost:14120/api';

export function fixtureConfig(manifest) {
  const copy = structuredClone(manifest);
  copy.app.id += '.fixture';
  copy.app.displayName += ' Fixture';
  copy.app.links = [];
  copy.app.schemes = copy.app.schemes.map((scheme) => `${scheme}-fixture`);
  copy.app.cleartextHosts = ['localhost'];
  // A standalone debug-signed APK can still embed config.release. Use the same
  // explicit test values for either selection inside this isolated copy.
  copy.config.api = api;
  copy.config.clientId = copy.config.clientId.debug;
  assert.ok(copy.config.clientId);
  return copy;
}

function build(name, generate) {
  assert.ok(name === 'listener' || name === 'studio', 'Specify listener or studio');
  const work = mkdtempSync(join(tmpdir(), 'syra-android-'));
  try {
    for (const dir of [name, 'shared']) {
      cpSync(join(root, dir), join(work, dir), {
        recursive: true,
        filter: (path) => basename(path) !== '.bloom',
      });
    }
    symlinkSync(join(root, 'toolchain'), join(work, 'toolchain'), 'dir');
    const cwd = join(work, name);
    const file = join(cwd, 'bloom.json');
    const config = fixtureConfig(JSON.parse(readFileSync(file, 'utf8')));
    writeFileSync(file, JSON.stringify(config, null, 2));
    const compiler = join(root, 'toolchain/node_modules/.bin/bloom');
    const result = Bun.spawnSync(
      [compiler, 'build', 'android', ...(generate ? ['--generate'] : [])],
      {
        cwd,
        env: { ...process.env, BLOOM_ANDROID_ABIS: 'arm64-v8a,x86_64' },
        stdout: 'inherit',
        stderr: 'inherit',
      },
    );
    assert.ok(result.success, 'Bloom Android build failed');
    const app = join(cwd, '.bloom/native/android/app/src/main');
    const kotlin = join(
      app,
      'kotlin/bloom',
      config.name.toLowerCase(),
      'buildconfig/BuildConfig.kt',
    );
    assert.ok(readFileSync(kotlin, 'utf8').includes(`BuildConfig__api: String = "${api}"`));
    const policy = readFileSync(join(app, 'res/xml/bloom_network_security.xml'), 'utf8');
    assert.deepEqual(policy.match(/<domain .*?<\/domain>/g), [
      '<domain includeSubdomains="false">localhost</domain>',
    ]);
    console.log(`${config.app.id}.dev`, api);
    if (!generate) {
      const out = join(root, name, '.bloom/dist/fixture');
      mkdirSync(out, { recursive: true });
      cpSync(
        join(cwd, '.bloom/dist/android', `${config.name}.apk`),
        join(out, `${config.name}-fixture.apk`),
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [name, mode] = Bun.argv.slice(2);
  assert.ok(!mode || mode === '--generate');
  build(name, mode === '--generate');
}
