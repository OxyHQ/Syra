// Run only on the job's fresh, offline emulator. Never target a connected phone.
import assert from 'node:assert/strict';
import { $ } from 'bun';
import { port, radio } from '../../audio-probe/bloom/android-audio/radio.mjs';

const app = process.env.PACKAGE;
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.ANDROID_SERIAL, 'emulator-5554');
assert.equal(app, 'fm.syra.app.sessiontest.dev');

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
      const value = names.find((name) => label.test(name));
      console.log(tap ? 'Tapped' : 'Found', label, value);
      return value;
    }
    await Bun.sleep(500);
  }
  assert.fail(`Missing ${label} in ${app}: ${labels.join(', ')}`);
}

async function offline() {
  assert.equal(await shell('getprop', 'ro.kernel.qemu'), '1');
  assert.equal(await shell('settings', 'get', 'global', 'airplane_mode_on'), '1');
  assert.equal(await shell('settings', 'get', 'global', 'wifi_on'), '0');
  const wifi = await shell('cmd', 'wifi', 'status');
  assert.match(wifi, /Wi-?Fi is disabled/i);
  console.log('Offline emulator, airplane mode on, wifi disabled');
}

const getTrace = () => shell('logcat', '-d', '-v', 'raw', '-s', 'SyraAudio:I');
const key = (name) => shell('input', 'keyevent', `KEYCODE_${name}`);
const dispatch = (action) => shell('cmd', 'media_session', 'dispatch', action);
const displayOff = async () => {
  const power = await shell('dumpsys', 'power');
  const off = power.match(/mWakefulness=Asleep|mWakefulness=Dozing/);
  assert.ok(off, 'Display should be asleep');
  console.log('Display', off[0]);
};
const played = new Set();

async function state(step, id, expect, min = 0) {
  const end = Date.now() + 11000;
  let row, states;
  do {
    const trace = await getTrace();
    const log = [...trace.matchAll(/title=(.+?) state=(\w+) ms=(\d+)/g)].at(-1);
    row = log?.[0];
    const dump = await shell('dumpsys', 'media_session');
    // Android 35 also reports an inactive com.android.music record with state NONE.
    // Check both the package and active flag of the same session.
    const records = dump.split(/^\s*package=/m).slice(1);
    const active = records.filter((section) => /^\s*active=true\s*$/m.test(section));
    states = active.flatMap((section) => [
      ...section.matchAll(/PlaybackState \{state=(\w+)\(\d+\), position=(-?\d+)/g),
    ]);
    const title = ['First tone', 'Second tone', 'Queue song', 'Queue upload'][id];
    if (
      active[0]?.split(/\s+/)[0] === app &&
      active.length === 1 &&
      active[0].includes(`description=${title}, Local radio`) &&
      states.length === 1 &&
      states[0][1] === expect &&
      log?.[1] === title &&
      log[2] === (expect === 'PLAYING' ? 'PLAYING' : 'STOPPED') &&
      Number(log[3]) >= min
    ) {
      const ms = Number(log[3]);
      console.log(step, title, row, states[0][0]);
      if (expect === 'PAUSED')
        assert.ok(Math.abs(ms - Number(states[0][2])) < 350, 'Session and decoder diverged');
      return ms;
    }
    await Bun.sleep(220);
  } while (Date.now() < end);
  assert.fail(
    step +
      ' wanted ' +
      id +
      ' ' +
      expect +
      ' >= ' +
      min +
      'ms. Got ' +
      row +
      ' ' +
      states.map((x) => x[0]).join(','),
  );
}

// Only on this loopback server. Synthetic session data is never persisted in
// a device slot and the media server accepts no authorization header.
const nonce = (sub) =>
  [
    'offline',
    Buffer.from(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
      'base64url',
    ),
    crypto.randomUUID(),
  ].join('.');
const accounts = { first: nonce('first'), second: nonce('second') };
const song = { id: 'same', title: 'Queue song', artistName: 'Local radio', isAvailable: true };
const upload = { ...song, kind: 'upload', title: 'Queue upload' };
const positions = [];
const writes = [];
const historyReaders = new Set();
let edit;
let trackReads = 0;
let release;
const held = new Promise((resolve) => {
  release = resolve;
});
let responded = false;
let stale = false;
let secondSeen = false;
const failures = [];
async function route(request) {
  const { hostname, pathname } = new URL(request.url);
  assert.ok(['localhost', '127.0.0.1'].includes(hostname));
  const auth = request.headers.get('authorization');
  const method = request.method;
  if (pathname.startsWith('/audio/')) {
    assert.ok(!auth);
    if (pathname === '/audio/stale.wav') stale = true;
    return radio(request);
  }
  const who = Object.keys(accounts).find((k) => auth === 'Bearer ' + accounts[k]);
  if (method !== 'GET' && pathname.startsWith('/api/')) writes.push([who, pathname]);
  if (pathname.startsWith('/api/test/')) {
    const user = pathname.split('/').pop();
    assert.ok(!auth && method === 'GET' && Object.hasOwn(accounts, user));
    if (user === 'second') secondSeen = true;
    return Response.json({ nonce: accounts[user] });
  }
  // Recommendations reloads the current account's history after a switch.
  // This is a read. Keep the playback POST under the first-account-only guard below.
  if (method === 'GET' && pathname === '/api/library/recently-played') {
    assert.equal(who, secondSeen ? 'second' : 'first');
    historyReaders.add(who);
    return Response.json({ tracks: [] });
  }
  if (pathname.startsWith('/oxy/')) return new Response(null, { status: 404 });
  if (
    [
      '/api/queue',
      '/api/queue/current',
      '/api/stream/same',
      '/api/uploads/same/stream',
      '/api/library/recently-played',
    ].includes(pathname)
  ) {
    assert.equal(who, 'first');
    switch (method + ' ' + pathname) {
      case 'GET /api/queue':
        return Response.json({ current: 2, tracks: [song, upload, song] });
      case 'PUT /api/queue':
        edit = await request.json();
        return Response.json({ queue: { current: 1, tracks: [song, song, upload] } });
      case 'PUT /api/queue/current':
        positions.push((await request.json()).index);
        return Response.json({ ok: true });
      case 'POST /api/library/recently-played':
        return Response.json({ ok: true });
      case 'GET /api/stream/same':
        if (++trackReads === 1) return Response.json({ url: 'http://localhost:14120/audio/0.wav' });
        await held;
        responded = true;
        return Response.json({ url: 'http://localhost:14120/audio/stale.wav' });
      case 'GET /api/uploads/same/stream':
        return Response.json({ url: 'http://localhost:14120/audio/1.m3u8' });
      default:
        assert.fail('Unexpected method');
    }
  }
  return radio(request);
}
async function until(check, label) {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await Bun.sleep(200);
  }
  assert.fail(label);
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const response = await route(request).catch(() => {
      failures.push([request.method, path]);
      return new Response(null, { status: 400 });
    });
    if (path.startsWith('/audio/') && request.method === 'GET' && response.ok) played.add(path);
    console.log(request.method, path, response.status);
    return response;
  },
});
try {
  await offline();
  await launch();
  const pid = await shell('pidof', app);
  assert.match(pid, /^\d+$/);
  await find(/^Podcasts$/, true);
  await find(/Local radio/, true);
  await find(/Play First tone/, true);
  const first = await state('WAV in Syra', 0, 'PLAYING', 500);
  assert.ok(played.has('/audio/0.wav'));
  await key('HOME');
  await Bun.sleep(1100);
  let launcher;
  for (let i = 0; i < 10 && !launcher; i++) {
    const activity = await shell('dumpsys', 'activity', 'activities');
    launcher = activity
      .split('\n')
      .find((line) => line.includes('ResumedActivity') && /launcher/i.test(line));
    if (!launcher) await Bun.sleep(300);
  }
  assert.ok(launcher, 'System Home never resumed');
  console.log('System Home resumed', launcher.trim());
  const home = await state('WAV on Home', 0, 'PLAYING', first + 850);
  const service = await shell('dumpsys', 'activity', 'services', app);
  assert.match(service, /SyraAudioService/);
  const foreground = service
    .split('\n')
    .find((line) => line.includes('isForeground=true') || /foregroundId=[1-9]/.test(line));
  assert.ok(foreground, 'Audio service was not in the foreground');
  console.log('Foreground service active');
  await key('SLEEP');
  let position;
  try {
    await Bun.sleep(1200);
    await displayOff();
    const lock = await state('Screen off', 0, 'PLAYING', home + 850);
    await Bun.sleep(2800);
    await state('Still off', 0, 'PLAYING', lock + 2250);
    await displayOff();
    await dispatch('pause');
    const paused = await state('System pause', 0, 'PAUSED');
    await Bun.sleep(950);
    assert.equal(await state('Stays paused', 0, 'PAUSED'), paused);
    await dispatch('play');
    await state('System resume', 0, 'PLAYING', paused + 1100);
    await dispatch('next');
    const second = await state('System next, HLS', 1, 'PLAYING', 400);
    assert.ok(played.has('/audio/1.m3u8'));
    await state('HLS still advancing', 1, 'PLAYING', second + 3200);
    assert.ok([...played].filter((s) => s.endsWith('.ts')).length >= 2);
    await displayOff();
    await dispatch('pause');
    position = await state('HLS locked pause', 1, 'PAUSED');
  } finally {
    await key('WAKEUP');
    await shell('wm', 'dismiss-keyguard');
  }
  await launch();
  assert.equal(await shell('pidof', app), pid);
  assert.equal(await state('Returned', 1, 'PAUSED'), position);
  await find(/^Play$/);
  const time = await find(/\d+:\d{2}\s*\/\s*\d+:\d{2}/);
  const visible = time.match(/(\d+):(\d{2})\s*\//);
  const seconds = Number(visible[1]) * 60 + Number(visible[2]);
  assert.ok(Math.abs(seconds * 1000 - position) < 1100, 'Incorrect Syra playhead');
  await $`adb exec-out screencap -p > ${process.env.RUNNER_TEMP}/guest-return.png`;
  await find(/^Play$/, true);
  await state('Syra resumed HLS', 1, 'PLAYING', position + 1050);
  await find(/^Pause$/, true);
  await state('Syra paused', 1, 'PAUSED', position + 1050);
  const trace = await getTrace();
  assert.ok(trace.includes('instance=1 '));
  assert.ok(!/instance=(?!1 )\d+ /.test(trace));
  assert.ok(!trace.includes('Session released'));
  await offline();
  console.log(
    'PASS one process and session, WAV Home and sleep, locked media controls, HLS, Syra timestamp',
    pid,
    position,
    seconds,
  );
  await find(/^Test A$/, true);
  await find(/^Move duplicate$/, true);
  await find(/first Edited row 1/);
  await state('Playing the moved second occurrence', 2, 'PLAYING', 300);
  assert.equal(edit.current, 1);
  assert.deepEqual(edit.refs, [
    { kind: 'track', id: 'same' },
    { kind: 'track', id: 'same' },
    { kind: 'upload', id: 'same' },
  ]);
  assert.deepEqual(positions, [2]);
  await dispatch('next');
  await state('System Next after moving the duplicate', 3, 'PLAYING', 400);
  await find(/first Edited row 2/);
  await until(() => positions.length >= 2, 'No saved queue cursor');
  assert.deepEqual(positions, [2, 2]);
  assert.ok(
    writes.some(([who, path]) => who === 'first' && path === '/api/library/recently-played'),
  );
  console.log('PASS system Next after moving duplicate from 2 to 1 plays the upload at 2');
  await find(/^Delay song$/, true);
  await until(() => trackReads === 2, 'No held request');
  const clears = (await getTrace()).match(/Output cleared/g)?.length ?? 0;
  await find(/^Test B$/, true);
  await find(/second .*row 0/);
  assert.ok(secondSeen);
  assert.ok(((await getTrace()).match(/Output cleared/g)?.length ?? 0) > clears);
  await until(() => historyReaders.has('second'), 'No read under the new account');
  assert.deepEqual([...historyReaders], ['first', 'second']);
  console.log('PASS both account history reads used the matching identity');
  const count = writes.length;
  release();
  await until(() => responded, 'Resolution was never released');
  await Bun.sleep(2200);
  assert.ok(!stale && count === writes.length);
  assert.ok(writes.every(([who]) => who === 'first'));
  assert.deepEqual(failures, []);
  const remaining = (await shell('dumpsys', 'media_session')).split(/^\s*package=/m).slice(1);
  assert.ok(!remaining.some((record) => record.startsWith(app) && /state=PLAYING/.test(record)));
  await offline();
  console.log('PASS late first-account stream cannot restart or write under second account');
} finally {
  release();
  server.stop(true);
}
