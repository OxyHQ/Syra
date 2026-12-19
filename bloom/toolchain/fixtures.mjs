import { resolve, sep } from 'node:path';

export const listener = 'https://listener.test';
export const studio = 'https://studio.test';
const root = (app) => resolve(import.meta.dir, '..', app, '.bloom/dist/web');
const worker = (await import(resolve(root('listener'), '_worker.js'))).default;
export const track = { id: 'song', title: 'Forest Rain', artistName: 'Syra', isAvailable: true };
export const catalog = {
  tracks: [track, { ...track, id: 'removed', title: 'Removed', copyrightRemoved: true }],
};
export const podcast = { id: 'show', title: 'Test radio' };
export const episodes = ['One', 'Two'].map((title, index) => ({
  title,
  id: String(index),
  duration: index === 0 ? 75 : 139,
  source: 'rss',
  enclosureUrl: index === 0 ? 'https://media.test/0.wav' : 'https://media.test/1.mp3',
  podcastTitle: podcast.title,
}));
// A real, finite mono PCM stream. No account, external media or server writes.
export function waveform(seconds = 20) {
  const pcm = Buffer.alloc(seconds * 8000 * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// Intercept requests before opening either app. Nothing reaches the network.
export async function harness(browser, { storageState, respond, locale = 'en-US' }) {
  const context = await browser.newContext({
    serviceWorkers: 'block',
    storageState,
    locale,
    viewport: { width: 390, height: 844 },
  });
  await context.routeWebSocket('**/*', (socket) => socket.close());
  const failures = [];
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  page.on('pageerror', (error) => failures.push(error.message));
  const headers = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  };
  await context.route('**/*', async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin === listener || origin === studio) {
      const dir = root(origin === listener ? 'listener' : 'studio');
      const path = resolve(dir, `.${pathname}`);
      if (path.startsWith(dir + sep) && (await Bun.file(path).exists()))
        return route.fulfill({ path });
      const shell = await Bun.file(resolve(dir, 'index.html')).text();
      if (origin === studio) return route.fulfill({ body: shell, contentType: 'text/html' });
      const env = {
        ASSETS: {
          fetch: async () => new Response(shell, { headers: { 'content-type': 'text/html' } }),
        },
      };
      const result = await worker.fetch(new Request(route.request().url()), env);
      return route.fulfill({
        body: await result.text(),
        status: result.status,
        contentType: 'text/html',
      });
    }

    if (route.request().method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
    if (origin === 'https://media.test') {
      // Exercise a real compressed track and a PCM episode in one queue.
      // Neither fixture is packaged with the clients.
      const mp3 = pathname === '/1.mp3';
      const audio = mp3
        ? Buffer.from(
            await Bun.file(
              resolve(import.meta.dir, '../../tests/audio/test-song.mp3'),
            ).arrayBuffer(),
          )
        : waveform(75);
      const offset = Number(/^bytes=(\d+)-/.exec(route.request().headers().range)?.[1] ?? 0);
      return route.fulfill({
        headers: {
          ...headers,
          'accept-ranges': 'bytes',
          'content-range': `bytes ${offset}-${audio.length - 1}/${audio.length}`,
        },
        status: 206,
        body: audio.subarray(offset),
        contentType: mp3 ? 'audio/mpeg' : 'audio/wav',
      });
    }
    try {
      const reply = await respond(route.request(), origin, pathname);
      return await route.fulfill({ headers, ...(reply ?? { status: 404, json: {} }) });
    } catch (error) {
      failures.push(`${pathname}: ${error.message}`);
      return route.abort();
    }
  });
  return { context, page, failures };
}
