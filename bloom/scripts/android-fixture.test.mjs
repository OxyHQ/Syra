import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fixtureConfig } from './android-fixture.mjs';
import { respond } from './android-fixture-server.mjs';

for (const app of ['listener', 'studio']) {
  test(`${app} fixture has an isolated package, links and origin`, () => {
    const source = readFileSync(new URL(`../${app}/bloom.json`, import.meta.url), 'utf8');
    const base = JSON.parse(source);
    const fixture = fixtureConfig(base);
    expect(JSON.stringify(base) === JSON.stringify(JSON.parse(source))).toBe(true);
    expect(fixture.config.api).toBe('http://localhost:14120/api');
    expect(fixture.app.cleartextHosts).toEqual(['localhost']);
    expect(fixture.app.id).toBe(`${base.app.id}.fixture`);
    expect(fixture.app.links).toEqual([]);
    expect(fixture.app.schemes.some((s) => base.app.schemes.includes(s))).toBe(false);
  });
}

test('loopback catalogue and seekable, distinct episodes', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: respond });
  try {
    const get = (path, init) => fetch(new URL(path, server.url), init);
    const search = await (await get('/api/search?q=Forest')).json();
    expect(search.results.tracks[0].title).toBe('Forest Rain');
    const { podcasts } = await (await get('/api/podcasts')).json();
    const { data } = await (await get(`/api/podcasts/${podcasts[0].id}`)).json();
    const sounds = [];
    for (const episode of data.episodes) {
      const url = new URL(episode.enclosureUrl);
      expect(url.origin).toBe('http://localhost:14120');
      const bytes = Buffer.from(await (await get(url.pathname)).arrayBuffer());
      expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
      expect(bytes.length).toBe(44 + episode.duration * 16000);
      const range = await get(url.pathname, { headers: { Range: 'bytes=77-153' } });
      expect(range.status).toBe(206);
      expect(range.headers.get('content-range')).toBe(`bytes 77-153/${bytes.length}`);
      expect(Buffer.from(await range.arrayBuffer()).equals(bytes.subarray(77, 154))).toBe(true);
      expect((await get(url.pathname, { headers: { Range: 'bytes=9999999-' } })).status).toBe(416);
      sounds.push(bytes);
    }
    expect(sounds.length).toBe(2);
    expect(sounds[0].equals(sounds[1])).toBe(false);
    expect((await get('/api/podcasts', { method: 'POST' })).status).toBe(405);
    expect((await get('/api/podcasts', { headers: { Cookie: 'fixture=refused' } })).status).toBe(
      403,
    );
    expect((await get('/api/stream/rain')).status).toBe(404);
  } finally {
    server.stop(true);
  }
});
