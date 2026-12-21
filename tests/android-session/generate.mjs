import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const repo = resolve(import.meta.dir, '../..');
const bloom = resolve(Bun.argv[2], 'bloom');
// Exercise the working Android tabs from #357. Refuse any change to the app's playback code.
for (const path of [
  'listener/Player.bloom',
  'shared/lib/SyraKit/Queue.bloom',
  'shared/lib/SyraKit/Playback.bloom',
]) {
  assert.equal(
    readFileSync(join(repo, 'bloom', path), 'utf8'),
    readFileSync(join(bloom, path), 'utf8'),
  );
}
const work = mkdtempSync(join(tmpdir(), 'syra-integration-'));
const listener = join(work, 'listener');
const read = (path) => readFileSync(path, 'utf8');
const save = (file, data) => writeFileSync(file, data);
const copy = (file, out) => cpSync(join(import.meta.dir, file), out);
function replace(file, needle, value) {
  const source = read(file);
  assert.equal(source.split(needle).length, 2, needle);
  save(
    file,
    source.replace(needle, () => value),
  );
}

for (const name of ['listener', 'shared']) {
  cpSync(join(bloom, name), join(work, name), {
    recursive: true,
    filter: (path) => basename(path) !== '.bloom',
  });
}
symlinkSync(join(bloom, 'toolchain'), join(work, 'toolchain'), 'dir');
const manifest = join(listener, 'bloom.json');
const config = JSON.parse(read(manifest));
assert.equal(config.app.id, 'fm.syra.app');
config.app.id = 'fm.syra.app.sessiontest';
config.app.links = [];
config.app.schemes = ['syra-session-test'];
config.app.queries = [];
config.app.permissions = ['android.permission.WAKE_LOCK'];
config.app.cleartextHosts = ['localhost'];
config.app.androidMediaPlaybackService = 'so.oxy.bloom.std.SyraAudioService';
config.config.api = 'http://localhost:14120/api';
config.config.clientId = 'offline-session-test';
save(manifest, JSON.stringify(config, null, 2));
replace(
  join(work, 'shared/lib/SyraKit/Session.bloom'),
  'https://api.oxy.so',
  'http://localhost:14120/oxy',
);

// All edits are to Bloom inputs in this temporary listener. No edits to generated
// Kotlin, Gradle or AndroidManifest.xml. Fail on changes to the source seams.
const module = join(listener, 'modules/SyraTransport');
const android = join(module, 'android/so/oxy/bloom/std');
mkdirSync(android, { recursive: true });
copy('SyraTransport.bloom', join(module, 'SyraTransport.bloom'));
copy('SyraAudioService.kt', join(android, 'SyraAudioService.kt'));
for (const file of ['MusicOutput.bloom', 'ContractPanel.bloom']) copy(file, join(listener, file));
const player = join(listener, 'Player.bloom');
replace(player, 'var player: VideoPlayer?', 'var player: MusicOutput?');
replace(player, 'let player: VideoPlayer', 'let player: MusicOutput');
replace(
  player,
  'player?.keepAlive(false)\n    player = none',
  'player?.close()\n    player = none',
);
replace(player, '      player?.keepAlive(false)\n', '');
replace(
  player,
  'let next = VideoPlayer(url: source)',
  'let next = MusicOutput(address: source.absoluteString, title: item.title, artist: item.byline)',
);
replace(player, '      next.keepAlive(true)\n', '');
replace(
  player,
  '      if playback.resolving',
  '      ContractPanel()\n      if playback.resolving',
);
const view = read(player);
const start = view.indexOf('      Video(player: player)');
const end = view.indexOf('      HStack(', start);
assert.ok(start > 0 && end > start && end - start < 550);
replace(player, view.slice(start, end), '');
assert.ok(!read(player).includes('VideoPlayer'));
const result = Bun.spawnSync([process.env.BLOOM_TEST, 'build', 'android', '--generate'], {
  cwd: listener,
  stdout: 'inherit',
  stderr: 'inherit',
});
assert.ok(result.success, 'contract generation failed');
const project = join(listener, '.bloom/native/android');
const main = join(project, 'app/src/main');
const xml = read(join(main, 'AndroidManifest.xml'));
const service =
  '<service android:name="so.oxy.bloom.std.SyraAudioService" android:exported="false" android:foregroundServiceType="mediaPlayback">';
assert.equal(xml.split(service).length, 2);
assert.match(xml, /androidx\.media3\.session\.MediaSessionService/);
assert.match(xml, /android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK/);
assert.equal(
  read(join(main, 'kotlin/so/oxy/bloom/std/SyraAudioService.kt')),
  read(join(import.meta.dir, 'SyraAudioService.kt')),
);
assert.ok(read(join(main, 'kotlin/bloom/syra/syra/MusicOutput.kt')).includes('syraListen('));
console.log('SESSION_PROJECT=' + project);
