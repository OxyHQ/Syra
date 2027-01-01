// Never rewrite the app, its network client, generated Kotlin or AndroidManifest.xml.
// Only the API origin and explicit localhost network permission differ for this test.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, resolve } from 'node:path';
const root = resolve(import.meta.dir, '../../bloom');
const work = mkdtempSync(join(tmpdir(), 'syra-android-playback-'));
for (const folder of ['listener', 'shared']) {
  cpSync(join(root, folder), join(work, folder), {
    recursive: true,
    filter: (path) => basename(path) !== '.bloom',
  });
}
symlinkSync(join(root, 'toolchain'), join(work, 'toolchain'), 'dir');
const app = join(work, 'listener');
const file = join(app, 'bloom.json');
const config = JSON.parse(readFileSync(file, 'utf8'));
assert.equal(config.app.id, 'fm.syra.app');
assert.equal(config.app.androidMediaPlaybackService, 'so.oxy.bloom.std.SyraAudioService');
config.config.api = 'http://localhost:14120/api';
config.app.cleartextHosts = ['localhost'];
writeFileSync(file, JSON.stringify(config, null, 2));
const result = Bun.spawnSync([process.env.BLOOM_TEST, 'build', 'android', '--generate'], {
  cwd: app,
  stdout: 'inherit',
  stderr: 'inherit',
});
assert.ok(result.success);
const project = join(app, '.bloom/native/android');
const main = join(project, 'app/src/main');
const service = 'so/oxy/bloom/std/SyraAudioService.kt';
assert.ok(
  readFileSync(join(main, 'kotlin', service)).equals(
    readFileSync(join(root, 'listener/modules/SyraTransport/android', service)),
  ),
);
assert.match(
  readFileSync(join(main, 'AndroidManifest.xml'), 'utf8'),
  /android:name="so\.oxy\.bloom\.std\.SyraAudioService" android:exported="false" android:foregroundServiceType="mediaPlayback"/,
);
const buildConfig = readFileSync(
  join(main, 'kotlin/bloom/syra/buildconfig/BuildConfig.kt'),
  'utf8',
);
assert.match(buildConfig, /http:\/\/localhost:14120\/api/);
assert.ok(!buildConfig.includes('https://api.syra.fm'));
console.log(`SESSION_PROJECT=${project}`);
