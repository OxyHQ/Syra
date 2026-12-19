// Run only on the job's fresh, offline emulator. Never target a connected phone.
import assert from 'node:assert/strict';
import { $ } from 'bun';
import { port, respond } from './android-fixture-server.mjs';

const app = process.env.PACKAGE;
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.ANDROID_SERIAL, 'emulator-5554');
assert.ok(['fm.syra.app.fixture.dev', 'fm.syra.studio.fixture.dev'].includes(app));

async function shell(...args) {
  return (await $`timeout 30 adb shell ${args}`.text()).trim();
}

async function launch() {
  const status = await shell(
    'am',
    'start',
    '-W',
    '-a',
    'android.intent.action.MAIN',
    '-c',
    'android.intent.category.LAUNCHER',
    '-n',
    `${app}/${app.slice(0, -4)}.MainActivity`,
  );
  assert.match(status, /Status: ok/);
  console.log(status);
  await Bun.sleep(1000);
}

// Use accessible names, never assume coordinates across emulator images.
async function find(label, tap = false) {
  let labels = [];
  const deadline = Date.now() + 60000;
  for (let attempt = 0; Date.now() < deadline; attempt++) {
    // Android can report a null root while the splash screen or a route exits.
    // Keep each snapshot unique so a missing file can never reuse old controls.
    const path = `/data/local/tmp/syra-${Date.now()}.xml`;
    const result = await $`timeout 20 adb shell uiautomator dump ${path}`.quiet().nothrow();
    const snapshot = await $`adb shell cat ${path}`.quiet().nothrow();
    const xml = snapshot.stdout.toString();
    if (!xml.includes('<hierarchy')) {
      console.log(
        'Waiting for UI',
        result.stdout.toString().trim(),
        result.stderr.toString().trim(),
      );
      await Bun.sleep(600);
      continue;
    }
    labels = [];
    // MediaCard labels its clickable cover, followed by a separate static caption.
    // Prefer the actual accessible control over a matching caption or shelf title.
    const nodes = [...xml.matchAll(/<node [^>]+>/g)].reverse();
    const rank = ([node]) =>
      Number(node.includes('clickable="true"')) * 2 + Number(/content-desc="[^"]+"/.test(node));
    if (tap) nodes.sort((a, b) => rank(b) - rank(a));
    const owners = new Set(nodes.map(([node]) => node.match(/package="([^"]*)"/)?.[1]));
    if (attempt === 0 || attempt === 5) console.log('UI nodes', nodes.length, [...owners]);
    for (const [node] of nodes) {
      const owner = node.match(/package="([^"]*)"/)?.[1];
      if (owner !== app && owner !== app.slice(0, -4)) continue;
      const names = [...node.matchAll(/(?:text|content-desc)="([^"]+)"/g)].map((m) => m[1]);
      labels.push(...names);
      if (!names.some((name) => label.test(name))) continue;
      const [x, y, right, bottom] = (node.match(/bounds="([^"]+)"/)?.[1].match(/\d+/g) ?? []).map(
        Number,
      );
      if (!(right > x && bottom > y)) continue;
      if (tap) await shell('input', 'tap', String((x + right) >> 1), String((y + bottom) >> 1));
      console.log(tap ? 'Tapped' : 'Found', label);
      return;
    }
    await Bun.sleep(500);
  }
  assert.fail(`Missing ${label} in ${app}: ${labels.join(', ')}`);
}

// The emulator has no speaker. Record Android's media state and playhead only.
async function mediaState(step) {
  const dump = await shell('dumpsys', 'media_session');
  const state = dump.match(/PlaybackState \{state=[\w()]+, position=-?\d+/g);
  console.log(step, state ?? 'No active media session');
}

const played = new Set();
const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  fetch(request) {
    const path = new URL(request.url).pathname;
    const response = respond(request);
    if (path.startsWith('/audio/') && request.method === 'GET' && response.ok) played.add(path);
    console.log(request.method, path, response.status);
    return response;
  },
});
try {
  await launch();
  const listener = app === 'fm.syra.app.fixture.dev';
  const gate = /Sign in with your Oxy account/;
  if (listener) {
    await find(/Forest Rain/);
    await find(/^Search$/);
    await find(/^Library$/);
    await $`adb exec-out screencap -p > ${process.env.RUNNER_TEMP}/guest-tabs.png`;
    await find(/^Podcasts$/, true);
    await find(/Discover shows/);
    await find(/Local radio/, true);
    await find(/Play First tone/, true);
    await find(/^Pause$/);
    for (let i = 0; i < 20 && !played.has('/audio/0.wav'); i++) await Bun.sleep(250);
    assert.ok(played.has('/audio/0.wav'));
    await mediaState('First tone');
  } else {
    await find(gate);
  }
  const pid = await shell('pidof', app);
  assert.ok(pid);
  await shell('input', 'keyevent', 'HOME');
  await Bun.sleep(2000);
  if (listener) await mediaState('Background');
  await launch();
  assert.equal(await shell('pidof', app), pid);
  if (listener) {
    // Bloom 2.8 pauses audible players on Home. Verify explicit user resumption.
    await find(/^Play$/, true);
    await find(/^Pause$/);
    await mediaState('Resumed');
    await find(/^Next track$/, true);
    await find(/^Pause$/);
    for (let i = 0; i < 20 && !played.has('/audio/1.wav'); i++) await Bun.sleep(250);
    assert.ok(played.has('/audio/1.wav'));
    await mediaState('Second tone');
    await $`adb exec-out screencap -p > ${process.env.RUNNER_TEMP}/guest-player.png`;
  } else {
    await find(gate);
  }
  console.log('Guest launch and resume passed', app, pid);
} finally {
  server.stop(true);
}
