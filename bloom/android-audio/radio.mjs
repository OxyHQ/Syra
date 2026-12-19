// Only extend the isolated, loopback-only catalogue. Transcode its second
// synthetic tone to VOD HLS so an Android skip actually exercises the HLS path.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync } from 'node:fs';
import { $ } from 'bun';
const root = resolve(Bun.argv[2]);
const { port, respond } = await import(
  pathToFileURL(join(root, 'bloom/scripts/android-fixture-server.mjs')).href
);
assert.equal(port, 14120);
export { port };
const dir = join(process.env.RUNNER_TEMP, 'guest-hls');
const local = (path) => new Request(`http://localhost:14120${path}`);

export async function radio(request) {
  const base = respond(request);
  // Respect the same rejection of credentials, nonlocal hosts and writes.
  const { pathname } = new URL(request.url);
  if (pathname === '/api/podcasts/local' && base.ok && request.method === 'GET') {
    const show = await base.json();
    const episode = show.data.episodes[1];
    assert.equal(episode.enclosureUrl, 'http://localhost:14120/audio/1.wav');
    episode.enclosureUrl = 'http://localhost:14120/audio/1.m3u8';
    return Response.json(show);
  }
  if (base.status !== 404 || !/^\/audio\/(1\.m3u8|note\d+\.ts)$/.test(pathname)) return base;
  const file = Bun.file(join(dir, pathname.slice(7)));
  if (!(await file.exists())) return base;
  const mime = pathname.endsWith('m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
  return new Response(request.method === 'HEAD' ? null : file, {
    headers: { 'Content-Type': mime, 'Content-Length': String(file.size) },
  });
}

if (import.meta.main) {
  mkdirSync(dir, { recursive: true });
  const clip = respond(local('/audio/1.wav'));
  assert.ok(clip.ok);
  await Bun.write(join(dir, 'tone.wav'), clip);
  await $`ffmpeg -loglevel error -y -i tone.wav -ar 44100 -c:a aac -b:a 64k -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_filename note%d.ts 1.m3u8`.cwd(
    dir,
  );
  const playlist = await (await radio(local('/audio/1.m3u8'))).text();
  assert.match(playlist, /#EXT-X-ENDLIST/);
  const files = playlist.split('\n').filter((line) => line && !line.startsWith('#'));
  assert.ok(files.length >= 10);
  for (const name of files) {
    assert.match(name, /^note\d+\.ts$/);
    const part = await radio(local(`/audio/${name}`));
    assert.ok(part.ok && Number(part.headers.get('Content-Length')) > 0);
  }
  assert.equal((await radio(new Request(local('/audio/1.m3u8'), { method: 'POST' }))).status, 405);
  assert.equal(
    (await radio(new Request(local('/audio/note0.ts'), { headers: { cookie: 'guest' } }))).status,
    403,
  );
  assert.equal((await radio(new Request('https://example.invalid/audio/1.m3u8'))).status, 403);
  assert.equal((await radio(local('/audio/tone.wav'))).status, 404);
  console.log('PASS local HLS segments', files.length);
}
