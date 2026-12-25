// Loopback only. A new process per emulator, short-lived synthetic identities,
// local audio and an in-memory queue. No forwarding and no persisted account data.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { $ } from 'bun';

const port = 14120;
const base = `http://localhost:${port}`;
const dir = process.env.RUNNER_TEMP;
const source = (name) => `${base}/audio/${name}`;
const notes = ['First', 'Second', 'Third'].map((title, i) => ({
  id: String(i),
  title,
  duration: i === 1 ? 60 : 180,
  source: 'rss',
  podcastTitle: 'Local radio',
  enclosureUrl: source(i === 1 ? 'stream.m3u8' : 'tone.wav'),
}));
const song = { id: 'same', title: 'Song', artistName: 'Local', isAvailable: true };
const upload = { ...song, kind: 'upload', title: 'Upload' };
const tokens = new Map(
  ['first', 'second'].map((sub) => [
    sub,
    [
      'offline',
      Buffer.from(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
        'base64url',
      ),
      crypto.randomUUID(),
    ].join('.'),
  ]),
);
const positions = [];
const segments = new Set();
let streams = 0;
let expired = 0;
let records = 0;
let moved = false;
let stale = false;
let second = false;
let violations = 0;
const delayed = Promise.withResolvers();
const release = Promise.withResolvers();

async function respond(request) {
  const { hostname, pathname } = new URL(request.url);
  assert.ok(['localhost', '127.0.0.1'].includes(hostname));
  assert.equal(request.headers.get('cookie'), null);
  const auth = request.headers.get('authorization');
  const method = request.method;
  const key = `${method} ${pathname}`;
  if (pathname.startsWith('/audio/')) {
    assert.ok(!auth && ['HEAD', 'GET'].includes(method));
    const name = pathname.slice(7);
    if (name === 'expired.wav') {
      expired++;
      return new Response(null, { status: 403 });
    }
    if (name === 'stale.wav') {
      stale = true;
      return new Response(null, { status: 410 });
    }
    assert.match(name, /^(tone\.wav|stream\.m3u8|note\d+\.ts)$/);
    if (name.endsWith('.ts')) segments.add(name);
    const type = name.endsWith('wav')
      ? 'audio/wav'
      : name.endsWith('ts')
        ? 'video/mp2t'
        : 'application/vnd.apple.mpegurl';
    const file = Bun.file(join(dir, name));
    return new Response(method === 'HEAD' ? null : file, {
      headers: { 'Content-Type': type, 'Content-Length': String(file.size) },
    });
  }
  if (key === 'GET /api/browse/popular/tracks') {
    return Response.json({ tracks: [{ ...song, id: 'rain', title: 'Forest Rain' }] });
  }
  if (key === 'GET /api/podcasts')
    return Response.json({ podcasts: [{ id: 'local', title: 'Local radio' }] });
  if (key === 'GET /api/podcasts/local') {
    assert.ok(!auth);
    return Response.json({
      data: { podcast: { id: 'local', title: 'Local radio' }, episodes: notes },
    });
  }
  if (key === 'GET /api/test/first' || key === 'GET /api/test/second') {
    assert.ok(!auth);
    const who = pathname.split('/').pop();
    if (who === 'second') second = true;
    return Response.json({ nonce: tokens.get(who) });
  }
  if (key === 'GET /api/test/held') {
    assert.ok(!auth);
    await delayed.promise;
    return Response.json({ ok: true });
  }
  if (key === 'GET /api/test/release') {
    assert.ok(second && auth === `Bearer ${tokens.get('second')}`);
    release.resolve();
    return Response.json({ ok: true });
  }
  if (key === 'GET /api/test/result') {
    assert.ok(!auth);
    assert.ok(second && !stale && moved);
    assert.deepEqual(positions, [2, 2, 0]);
    assert.ok(segments.size >= 2 && expired >= 1);
    assert.equal(streams, 4);
    assert.equal(records, 2);
    assert.equal(violations, 0);
    return Response.json({
      positions,
      segments: segments.size,
      expired,
      records,
      streams,
      violations,
    });
  }
  const first = auth === `Bearer ${tokens.get('first')}`;
  if (method !== 'GET' || pathname.includes('/stream') || pathname === '/api/queue') {
    assert.ok(first && !second);
  }
  switch (key) {
    case 'GET /api/queue':
      return Response.json({ current: 2, tracks: [song, upload, song] });
    case 'PUT /api/queue/current':
      positions.push((await request.json()).index);
      return Response.json({ ok: true });
    case 'PUT /api/queue': {
      const edit = await request.json();
      assert.equal(edit.current, 1);
      assert.deepEqual(edit.refs, [
        { kind: 'track', id: 'same' },
        { kind: 'track', id: 'same' },
        { kind: 'upload', id: 'same' },
      ]);
      moved = true;
      return Response.json({ ok: true });
    }
    case 'POST /api/library/recently-played':
      assert.deepEqual(await request.json(), { trackId: 'same' });
      records++;
      return Response.json({ ok: true });
    case 'GET /api/stream/same':
      streams++;
      if (streams === 1) return Response.json({ url: source('expired.wav') });
      if (streams <= 3) return Response.json({ url: source('tone.wav') });
      assert.equal(streams, 4);
      delayed.resolve();
      await release.promise;
      return Response.json({ url: source('stale.wav') });
    case 'GET /api/uploads/same/stream':
      return Response.json({ url: source('stream.m3u8') });
    default:
      assert.equal(method, 'GET');
      return Response.json({ tracks: [], albums: [], artists: [], playlists: [], podcasts: [] });
  }
}
if (import.meta.main) {
  assert.ok(dir);
  await $`ffmpeg -loglevel error -y -f lavfi -i sine=frequency=440:duration=180 -ar 16000 tone.wav`.cwd(
    dir,
  );
  await $`ffmpeg -loglevel error -y -f lavfi -i sine=frequency=554:duration=60 -ar 44100 -c:a aac -b:a 64k -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_filename note%d.ts stream.m3u8`.cwd(
    dir,
  );
  Bun.serve({
    hostname: '127.0.0.1',
    port,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      try {
        const response = await respond(request);
        console.log(request.method, path, response.status);
        return response;
      } catch {
        violations++;
        console.error('Unexpected request', request.method, path);
        return new Response(null, { status: 400 });
      }
    },
  });
}
export { respond };
