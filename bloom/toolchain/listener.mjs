import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { listener, harness } from './fixtures.mjs';
import { returningDevice } from './authenticated.mjs';

// Original geometrical record sleeves, only served by the offline browser fixture.
const sleeves = [
  ['Solstice', 'Ona Costa', 'f35723', '351b43', 'ffd099'],
  ['Overtone', 'Daryl Blue', '05275c', '51bdeb', 'e1f7f6'],
  ['Fever Dream', 'Stella June', 'd4bde7', '881c3e', 'f3e5b2'],
  ['In Motion', 'Velvet Age', '02342f', 'c0f17c', 'a7c7ac'],
  ['Voltage', 'Two Moons', 'db3747', '3e1850', 'ffbdd2'],
  ['Distant Lights', 'Mar & Sol', '131b2d', '7c55ec', 'ffe392'],
  ['All Night', 'Kino', 'ddac73', '623236', 'f9eadf'],
  ['Satellites', 'Eli Summers', 'a8d9ea', '2843ad', 'f8eacc'],
];
function artwork(i) {
  const [title, , a, b, c] = sleeves[i];
  const shapes = Array.from({ length: 28 }, (_, j) => {
    if (i % 4 === 0)
      return `<path d="M0 ${210 + j * 9} Q110 ${110 + j * 14} 200 ${215 + j * 6} T400 ${210 + j * 7} V400 H0Z" fill="#${b}" stroke="#${a}" stroke-width="2"/>`;
    if (i % 4 === 1)
      return `<ellipse cx="200" cy="225" rx="92" ry="177" fill="none" stroke="#${c}" stroke-width="2" transform="rotate(${j * 5} 200 225)"/>`;
    if (i % 4 === 2)
      return `<circle cx="${80 + j * 9}" cy="${145 + 83 * Math.sin(j / 5)}" r="${52 + j}" fill="#${a}" stroke="#${b}" stroke-width="6"/>`;
    return `<rect x="${j * 14}" y="${j * 10}" width="10" height="200" fill="#${b}" transform="rotate(-22 200 200)"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
  <defs><linearGradient id="bg" x2="0" y2="1"><stop stop-color="#${a}"/><stop offset="1" stop-color="#${b}"/></linearGradient></defs>
  <rect width="400" height="400" fill="url(#bg)"/><circle cx="200" cy="200" r="112" fill="#${c}"/>${shapes}
  <text x="200" y="${i % 2 ? 365 : 60}" text-anchor="middle" font-size="${title.length > 9 ? 38 : 50}" font-family="sans-serif" font-weight="900" letter-spacing="-2" fill="#${i === 2 ? b : c}">${title.toUpperCase()}</text></svg>`;
}
const tracks = sleeves.map(([title, artistName], i) => ({
  title,
  artistName,
  artistId: `a${i}`,
  id: `t${i}`,
  isAvailable: true,
  duration: 201 + i * 17,
  coverArt: `https://covers.test/${i}`,
}));
const albums = tracks.map((row, i) => ({ ...row, id: `album${i}`, title: `${row.title} EP` }));
const artists = tracks.map((row, i) => ({
  id: `a${i}`,
  name: row.artistName,
  image: row.coverArt,
}));
const playlists = [
  'Late Summer',
  'Between Waves',
  'Cloud Nine',
  'Green Room',
  'Rosé',
  'Midnight Club',
  'Gold Dust',
  'Cool Air',
].map((name, i) => ({ id: `p${i}`, name, coverArt: tracks[(i + 3) % 8].coverArt }));
const responses = {
  '/api/browse/made-for-you': { albums, tracks },
  '/api/library/recently-played': { tracks: tracks.slice(2) },
  '/api/playlists': { playlists },
  '/api/browse/popular/tracks': { tracks },
  '/api/browse/popular/albums': { albums },
  '/api/browse/popular/artists': { artists },
  '/api/albums/album0': { album: albums[0] },
  '/api/albums/album0/tracks': {
    tracks: tracks.map((row) => ({
      ...row,
      artistName: albums[0].artistName,
      coverArt: albums[0].coverArt,
    })),
  },
  '/api/search': {
    results: { tracks: tracks.slice(0, 3), albums, artists, playlists },
    counts: { total: 27 },
  },
  '/api/episodes/continue': {
    episodes: [
      {
        id: 'ep',
        title: 'Colour and sound',
        podcastTitle: 'The studio',
        coverArt: tracks[6].coverArt,
        duration: 750,
        progressSec: 138,
      },
    ],
  },
  '/api/stream/t0': { url: 'https://media.test/song.wav' },
};
export async function listenerLayout(browser) {
  const { storageState, user } = returningDevice();
  let failSearch = true;
  const { page, context, failures } = await harness(browser, {
    storageState,
    respond(req, origin, path) {
      if (origin === 'https://covers.test')
        return { contentType: 'image/svg+xml', body: artwork(Number(path.slice(1))) };
      if (origin === 'https://api.oxy.so' && path.startsWith('/auth/oauth/client/'))
        return {
          json: {
            application: {
              id: 'app1',
              name: 'Syra',
              type: 'first_party',
              isOfficial: true,
              isInternal: false,
              scopes: [],
            },
          },
        };
      if (origin === 'https://api.oxy.so' && path === '/users/me') return { json: user };
      if (origin === 'https://api.syra.fm' && path === '/api/search') {
        const query = new URL(req.url()).searchParams.get('q');
        if (query === 'empty') return { json: { results: {}, counts: { total: 0 } } };
        if (query === 'retry' && failSearch) {
          failSearch = false;
          return { status: 400, json: {} };
        }
      }
      if (origin === 'https://api.syra.fm') return { json: responses[path] ?? {} };
    },
  });
  const out = process.env.SYRA_CAPTURES;
  const shot = async (name) => {
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      `${name} overflows`,
    );
    if (!out) return;
    await mkdir(out, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    await page.screenshot({
      path: `${out}/${page.viewportSize().width}-${name}.jpg`,
      quality: 86,
      animations: 'disabled',
    });
  };
  const play = page.getByRole('button', { name: 'Play Solstice', exact: true }).first();
  try {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 930 });
      await page.goto(listener);
      await play.waitFor();
      await shot('home');
      await page.goto(`${listener}/search?q=Solstice`);
      await play.waitFor();
      if (width === 1440) {
        await page.locator('[aria-label="Search"][aria-selected="true"]:visible').first().waitFor();
      }
      await shot('search');
      await page.goto(`${listener}/library`);
      await page.getByText('Late Summer', { exact: true }).first().waitFor();
      await shot('library');
      await page.goto(`${listener}/album/album0`);
      await play.waitFor();
      await shot('album');
      await play.click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('audio,video')].some(
          (el) => !el.paused && el.currentTime > 0,
        ),
      );
      await shot('player');
      const decoder = await page.locator('video, audio').elementHandle();
      const started = await decoder.evaluate((el) => el.currentTime);
      const playing = async () => {
        assert.equal(await page.locator('video, audio').count(), 1);
        await page.waitForFunction(
          ({ el, start }) =>
            el.isConnected && !el.paused && !el.muted && !el.error && el.currentTime > start,
          { el: decoder, start: started },
          { timeout: 4000 },
        );
        await page.getByRole('button', { name: 'Pause', exact: true }).first().waitFor();
      };
      if (width === 1440) {
        await page.getByRole('button', { name: 'Queue', exact: true }).last().click();
        await page.getByRole('button', { name: 'Saved queue', exact: true }).waitFor();
        await playing();
        await shot('queue');
        await page.getByRole('button', { name: 'Close', exact: true }).last().click();
        await page
          .getByRole('button', { name: 'Saved queue', exact: true })
          .waitFor({ state: 'hidden' });
      }
      await page.getByLabel('Home', { exact: true }).first().click();
      await page.waitForURL(`${listener}/`);
      await playing();
      await shot('navigating');
      if (width === 1440) {
        for (const w of [1023, 1024]) {
          await page.setViewportSize({ width: w, height: 844 });
          const sidebar = page.getByText('Liked Songs', { exact: true }).first();
          await sidebar.waitFor({ state: w === 1024 ? 'visible' : 'hidden' });
          await playing();
          await shot('home');
        }
      }
      await page.getByLabel('Search', { exact: true }).first().click();
      await page.waitForURL(`${listener}/search`);
      const search = page.locator('input:visible').first();
      await search.fill('Solstice');
      await search.press('Enter');
      await page.waitForURL(`${listener}/search?q=Solstice`);
      await page.getByText('Albums', { exact: true }).first().waitFor();
      await playing();
      await page.getByRole('button', { name: 'Pause', exact: true }).first().click();
      await page.waitForFunction((el) => el.paused, decoder);
      const slider = page.getByRole('slider').first();
      await slider.press('Home');
      await page.waitForFunction((el) => el.currentTime < 0.5, decoder);
      if (width === 390) {
        const query = 'Buhos + A&B / canción?';
        await search.fill(`  ${query}  `);
        assert.equal(new URL(page.url()).searchParams.get('q'), 'Solstice');
        await page
          .getByRole('button', { name: 'Search', exact: true })
          .filter({ visible: true })
          .first()
          .click();
        await page.waitForURL((url) => url.searchParams.get('q') === query);
        await page.reload();
        await play.waitFor();
        assert.equal(await search.inputValue(), query);
        await page.getByRole('button', { name: 'Clear search query' }).click();
        await page.waitForURL(`${listener}/search`);
        await page.reload();
        await search.waitFor();
        assert.equal(await search.inputValue(), '');
        await search.fill('empty');
        await search.press('Enter');
        await page.getByText('No results', { exact: true }).first().waitFor();
        await search.fill('retry');
        await search.press('Enter');
        await page.getByRole('button', { name: 'Try again', exact: true }).first().click();
        await page.getByText('Albums', { exact: true }).first().waitFor();
      }
    }
    assert.deepEqual(failures, []);
    console.log(
      'PASS listener catalogue, navigation, queue, search, one decoder at 390, 1023, 1024 and 1440',
    );
  } catch (error) {
    console.warn(page.url(), (await page.locator('body').innerText()).slice(0, 500), failures);
    throw error;
  } finally {
    await context.close();
  }
}
