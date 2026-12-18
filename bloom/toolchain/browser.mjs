import assert from 'node:assert/strict';
import { resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';

const listener = 'https://listener.test';
const studio = 'https://studio.test';
const root = (app) => resolve(import.meta.dir, '..', app, '.bloom/dist/web');
const worker = (await import(resolve(root('listener'), '_worker.js'))).default;
const track = { id: 'song', title: 'Forest Rain', artistName: 'Syra', isAvailable: true };
const catalog = {
  tracks: [track, { ...track, id: 'removed', title: 'Removed', copyrightRemoved: true }],
};
const podcast = { id: 'show', title: 'Test radio' };
const episodes = ['One', 'Two'].map((title, index) => ({
  title,
  id: String(index),
  duration: 20,
  source: 'rss',
  enclosureUrl: `https://media.test/${index}.wav`,
  podcastTitle: podcast.title,
}));
const responses = {
  '/api/podcasts/show': { data: { podcast, episodes } },
  '/api/search': { results: catalog, counts: { total: 1 } },
  '/api/tracks/song': track,
  '/api/browse/popular/tracks': catalog,
  '/api/podcasts': { podcasts: [podcast] },
  '/api/rooms': { rooms: [{ id: 'room', title: 'Open mic' }] },
};

// A real, finite mono PCM stream. No account, external media or server writes.
function waveform() {
  const pcm = Buffer.alloc(20 * 8000 * 2);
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
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const context = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 390, height: 844 },
  });
  const failures = [];
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  page.on('pageerror', (error) => failures.push(error.message));
  const headers = { 'access-control-allow-origin': '*' };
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
    if (origin === 'https://media.test')
      return route.fulfill({ headers, body: waveform(), contentType: 'audio/wav' });
    if (origin === 'https://api.syra.fm') {
      if (route.request().method() !== 'GET' || pathname.includes('/stream'))
        failures.push(pathname);
      return route.fulfill({ headers, json: responses[pathname] ?? {} });
    }
    return route.fulfill({ status: 404, headers, json: {} });
  });
  const button = (name) => page.getByRole('button', { name, exact: true }).first();
  const sound = (file, paused = false) =>
    page.waitForFunction(
      ([name, stopped]) =>
        Array.from(document.querySelectorAll('video, audio')).some(
          (el) =>
            el.currentSrc.endsWith(name) &&
            el.currentTime > 0 &&
            !el.error &&
            !el.muted &&
            el.paused === stopped,
        ),
      [file, paused],
    );
  await page.goto(`${listener}/podcasts/show`);
  await button('Play One').click();
  await sound('0.wav');
  await button('Pause').click();
  await sound('0.wav', true);
  await button('Play').click();
  await sound('0.wav');
  await button('Next').click();
  await sound('1.wav');
  await button('Previous').click();
  await sound('0.wav');
  await page.getByLabel('Home', { exact: true }).first().click();
  await button('Play Forest Rain').waitFor();
  await sound('0.wav');
  await page.getByText('Syra', { exact: true }).first().waitFor();
  assert.equal(await page.locator('[data-bloom-origin-frame]').count(), 0);
  assert.equal(await page.getByText('Removed', { exact: true }).count(), 0);
  await page.getByText('Privacy', { exact: true }).first().waitFor();
  console.log('PASS playback controls, navigation, served frame, footer and takedowns');
  await page.goto(`${listener}/search?q=Forest`);
  await button('Play Forest Rain').waitFor();
  await page.getByText('Forest Rain', { exact: true }).first().click();
  await page.waitForURL(`${listener}/track/song`);
  await button('Play').click();
  await page.getByRole('dialog').getByText('Use your Oxy account').waitFor();
  await page.goto(`${listener}/live`);
  await button('Join Open mic').waitFor();
  await page.goto(`${studio}/music`);
  await page.getByText('Sign in with your Oxy account to continue.', { exact: true }).waitFor();
  assert.deepEqual(failures, []);
  console.log('PASS search, deep link, guest stream gate, Live and Studio');
} finally {
  await browser.close();
}
