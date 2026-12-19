// Temporary debug-only overlay for the pinned guest fixture on PR 357.
// No APK assembly, credentials, deployment, installation or changes to the checkout.
import { strict as assert } from 'node:assert';
import { basename, join, resolve } from 'node:path';
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const repo = resolve(Bun.argv[2] ?? '.');
const bloom = join(repo, 'bloom');
const { fixtureConfig } = await import(
  pathToFileURL(join(bloom, 'scripts/android-fixture.mjs')).href
);
const work = mkdtempSync(join(tmpdir(), 'syra-audio-probe-'));
const text = (file) => readFileSync(file, 'utf8');
const output = (file, value) => writeFileSync(file, value);
for (const folder of ['listener', 'shared']) {
  cpSync(join(bloom, folder), join(work, folder), {
    recursive: true,
    filter: (file) => basename(file) !== '.bloom',
  });
}
symlinkSync(join(bloom, 'toolchain'), join(work, 'toolchain'), 'dir');
const cwd = join(work, 'listener');
const manifest = join(cwd, 'bloom.json');
const config = fixtureConfig(JSON.parse(text(manifest)));
config.app.id += '.background';
config.app.displayName = 'Syra Audio Probe';
config.app.schemes = ['syra-audio-probe'];
assert.equal(config.app.id, 'fm.syra.app.fixture.background');
assert.equal(config.config.api, 'http://localhost:14120/api');
assert.deepEqual(config.app.links, []);
output(manifest, JSON.stringify(config, null, 2));
const compiler = join(bloom, 'toolchain/node_modules/.bin/bloom');
assert.ok(
  Bun.spawnSync([compiler, 'build', 'android', '--generate'], {
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
  }).success,
);
const project = join(cwd, '.bloom/native/android');
const app = join(project, 'app');
const main = join(app, 'src/main');
const debug = join(app, 'src/debug');
const src = join(main, 'kotlin/bloom/syra');
const build = join(app, 'build.gradle.kts');
assert.ok(
  text(join(src, 'buildconfig/BuildConfig.kt')).includes(
    'BuildConfig__api: String = "http://localhost:14120/api"',
  ),
);
assert.ok(text(build).includes('applicationIdSuffix = ".dev"'));
assert.ok(text(build).includes('androidx.media3:media3-session:1.9.1'));
assert.ok(text(build).includes('androidx.media3:media3-exoplayer:1.9.1'));
assert.ok(text(build).includes('androidx.media3:media3-exoplayer-hls:1.9.1'));
const beforeVideo = text(join(main, 'kotlin/so/oxy/bloom/ui/Video.kt'));
const policy = text(join(main, 'res/xml/bloom_network_security.xml'));
assert.deepEqual(policy.match(/<domain .*?<\/domain>/g), [
  '<domain includeSubdomains="false">localhost</domain>',
]);
output(
  build,
  text(build) +
    '\nandroidComponents.beforeVariants(androidComponents.selector().all()) { variant ->\n  if (variant.buildType != "debug") variant.enable = false\n}\n',
);
const manifestFile = join(debug, 'AndroidManifest.xml');
const overlay = text(join(import.meta.dir, 'AndroidManifest.xml'));
assert.match(text(manifestFile), /<profileable android:shell="true"/);
output(
  manifestFile,
  overlay.replace('<application>', '<application>\n    <profileable android:shell="true" />'),
);
cpSync(join(import.meta.dir, 'src'), join(debug, 'kotlin/fm/syra/probe'), { recursive: true });

assert.ok(text(join(src, 'syra/app__layout.kt')).includes('Playback__shared.reset()'));
assert.ok(text(join(src, 'syra/app_live.kt')).includes('Playback__shared.reset()'));
const file = join(src, 'syra/Player.kt');
let code = text(file);
function once(before, after) {
  assert.equal(code.split(before).length, 2, `Bloom output changed: ${before.slice(0, 50)}`);
  code = code.replace(before, () => after);
}
once(
  'import androidx.compose.runtime.*',
  'import androidx.compose.runtime.*\nimport fm.syra.probe.SyraOutput\nimport fm.syra.probe.LocalShow',
);
once('    player?.keepAlive(false)\n    player = null', '    player?.close()\n    player = null');
once(
  '      player?.pause()\n      player?.keepAlive(false)\n      LiveSession__shared.leave()\n      val next = VideoPlayer(source.absoluteString)',
  `      if (syra.account.isSignedIn || !LocalShow.accepts(list.map { it.enclosure }, position.toInt(), source.absoluteString)) {
        notice = "Open Local radio in this isolated guest build"
        return@mainIsolated
      }
      LiveSession__shared.leave()
      val next = player ?: SyraOutput(BloomPlatform.context,
        { selected -> if (items.size == 2) index = selected.toLong() },
        { notice = "Local media session unavailable" })
      next.select(position.toInt())`,
);
once('      next.keepAlive(true)\n', '');
const pictures = code.split('\n').filter((line) => line.startsWith('  Video(player = player,'));
assert.equal(pictures.length, 1);
once(pictures[0], '  // Media3 reports elapsed time and selection through the service controller.');
assert.equal(code.match(/VideoPlayer/g)?.length, 4);
code = code.replaceAll('VideoPlayer', 'SyraOutput');
assert.doesNotMatch(code, /\bVideo\(|VideoPlayer|keepAlive\(/);
assert.equal(code.match(/\bSyraOutput\(/g)?.length, 1);
assert.ok(code.includes('player?.close()'));
assert.ok(code.includes('val next = player ?: SyraOutput('));
assert.ok(code.includes('syra.account.openSignIn()'));
assert.ok(code.includes('MiniPlayer('));
output(file, code);
assert.equal(text(join(main, 'kotlin/so/oxy/bloom/ui/Video.kt')), beforeVideo);
console.log('PASS single Syra output, unchanged Bloom video runtime, guest-only manifest');
console.log(`PROBE_PROJECT=${project}`);
