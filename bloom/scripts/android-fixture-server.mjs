// Guest-only loopback service for the Android fixture packages. No account or proxy.
export const port = 14120;
const show = { id: 'local', title: 'Local radio' };
const track = { id: 'rain', title: 'Forest Rain', artistName: 'Fixture', isAvailable: true };
const duration = 30;
const episodes = ['First tone', 'Second tone'].map((title, i) => ({
  id: String(i),
  title,
  duration,
  source: 'rss',
  podcastTitle: show.title,
  enclosureUrl: `http://localhost:${port}/audio/${i}.wav`,
}));

// Two quiet, pulsed notes distinguish a successful skip from a title change.
function tone(hz) {
  const rate = 8000;
  const size = duration * rate * 2;
  const data = Buffer.alloc(44 + size);
  data.write('RIFF');
  data.writeUInt32LE(size + 36, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(size, 40);
  for (let i = 0; i < size / 2; i++) {
    const phase = (i % rate) / rate;
    const level = phase < 0.5 ? Math.sin(2 * Math.PI * phase) ** 2 : 0;
    data.writeInt16LE(Math.round(1600 * level * Math.sin(2 * Math.PI * hz * phase)), 44 + 2 * i);
  }
  return data;
}

const clips = [tone(330), tone(494)];
const routes = new Map([
  ['/api/browse/popular/tracks', { tracks: [track] }],
  ['/api/browse/popular/albums', { albums: [] }],
  ['/api/browse/popular/artists', { artists: [] }],
  ['/api/browse/made-for-you', {}],
  ['/api/tracks/rain', track],
  ['/api/podcasts', { podcasts: [show] }],
  ['/api/podcasts/local', { data: { podcast: show, episodes } }],
]);

function audio(request, clip) {
  const range = request.headers.get('range');
  const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
  const start = match ? Number(match[1]) : 0;
  const end = Math.min(match?.[2] ? Number(match[2]) : clip.length - 1, clip.length - 1);
  if (range && (!match || start > end)) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${clip.length}` },
    });
  }
  const headers = new Headers({
    'Content-Type': 'audio/wav',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
  });
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${clip.length}`);
  return new Response(request.method === 'HEAD' ? null : clip.subarray(start, end + 1), {
    status: range ? 206 : 200,
    headers,
  });
}

export function respond(request) {
  if (request.headers.has('authorization') || request.headers.has('cookie'))
    return new Response(null, { status: 403 });
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
  const url = new URL(request.url);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname))
    return new Response(null, { status: 403 });
  const clip = /^\/audio\/([01])\.wav$/.exec(url.pathname);
  if (clip) return audio(request, clips[Number(clip[1])]);
  if (url.pathname === '/api/search') {
    const match = track.title
      .toLowerCase()
      .includes((url.searchParams.get('q') ?? '').toLowerCase());
    return Response.json({
      results: { tracks: match ? [track] : [] },
      counts: { total: match ? 1 : 0 },
    });
  }
  return routes.has(url.pathname)
    ? Response.json(routes.get(url.pathname))
    : new Response(null, { status: 404 });
}

if (import.meta.main) {
  Bun.serve({ hostname: '127.0.0.1', port, fetch: respond });
  console.log(`Local radio at http://127.0.0.1:${port}/api/podcasts`);
}
