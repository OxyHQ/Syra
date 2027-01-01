import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

import { listener, studio, catalog, track, podcast, episodes, harness } from './fixtures.mjs';
import { listenerLayout } from './listener.mjs';
import { authenticated } from './authenticated.mjs';
const longTitle = 'A long episode title that must leave room for playback controls';
const responses = {
  '/api/podcasts/show': {
    data: {
      podcast,
      episodes: [
        { ...episodes[0], title: longTitle, coverArt: listener + '/favicon.ico' },
        episodes[1],
      ],
      persons: [{ name: 'Radio host', linkedArtistId: 'host' }],
    },
  },
  '/api/search': { results: catalog, counts: { total: 1 } },
  '/api/tracks/song': track,
  '/api/browse/popular/tracks': catalog,
  '/api/podcasts': { podcasts: [podcast] },
  '/api/rooms': { rooms: [{ id: 'room', title: 'Open mic' }] },
};

// Reproduce a privacy filter blocking the optional script injected by the edge.
// A blocking script here guarantees the error precedes the module's first paint.
async function startup(browser, origin, missingEntry) {
  const { context, page } = await harness(browser, { respond: () => ({ json: {} }) });
  const dir = origin === listener ? 'listener' : 'studio';
  const shell = await Bun.file(
    new URL(`../${dir}/.bloom/dist/web/index.html`, import.meta.url),
  ).text();
  const beacon = 'https://static.cloudflareinsights.com/beacon.min.js';
  let documents = 0;
  let blocked = 0;
  await page.route(origin + '/', (route) => {
    documents++;
    if (documents > 2) return route.abort();
    return route.fulfill({
      contentType: 'text/html',
      body: missingEntry
        ? shell
        : shell.replace('</body>', `<script src="${beacon}"></script></body>`),
    });
  });
  await page.route(beacon, (route) => {
    blocked++;
    return route.abort();
  });
  if (missingEntry) await page.route('**/entry.js*', (route) => route.abort());
  try {
    await page.goto(origin, { waitUntil: 'commit' });
    if (missingEntry) {
      await page.locator('[data-bloom-boot-failure]').waitFor();
      assert.equal(documents, 2, 'retry a broken entry once');
    } else {
      await page.locator('#root button:visible').first().waitFor();
      assert.equal(blocked, 1);
      assert.equal(documents, 1, 'analytics must not restart the app');
      assert.doesNotMatch(await page.locator('body').innerText(), /The app could not start/);
    }
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const { context, page, failures } = await harness(browser, {
    respond(request, origin, pathname) {
      if (origin !== 'https://api.syra.fm') return;
      if (request.method() !== 'GET' || pathname.includes('/stream'))
        throw new Error('guest private request');
      return { json: responses[pathname] ?? {} };
    },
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
  await button('Radio host').waitFor();
  await button(`Play ${longTitle}`).click();
  await sound('0.wav');
  await button('Pause').click();
  await sound('0.wav', true);
  await button('Play').click();
  await sound('0.wav');
  await page
    .getByText(/^0:0\d \/ 1:15$/)
    .first()
    .waitFor();
  const next = button('Next track');
  for (const width of [320, 390, 1024, 1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForFunction((w) => window.innerWidth === w, width);
    for (const control of [button('Pause'), next]) {
      const rect = await control.boundingBox();
      assert.ok(
        rect && rect.x >= 0 && rect.x + rect.width <= width,
        `clipped playback control at ${width}`,
      );
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  await next.click();
  await sound('1.mp3');
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('video, audio')).some(
      (el) => el.currentSrc.endsWith('1.mp3') && el.duration > 135 && el.duration < 143,
    ),
  );
  await button('Previous').click();
  await sound('0.wav');
  await page.getByLabel('Home', { exact: true }).first().click();
  await button('Play Forest Rain').waitFor();
  await sound('0.wav');
  await page.getByText('Syra', { exact: true }).first().waitFor();
  assert.equal(await page.locator('[data-bloom-origin-frame]').count(), 0);
  assert.equal(await page.getByText('Removed', { exact: true }).count(), 0);
  await page.getByText('Privacy', { exact: true }).first().waitFor();
  // The hydrated footer links the way the served one does: plain anchors, no nofollow.
  for (const href of ['https://oxy.so/', 'https://mention.org/']) {
    const anchors = page.locator(`a[href="${href}"]`);
    assert.equal(await anchors.count(), 1, `hydrated footer link to ${href}`);
    assert.doesNotMatch((await anchors.first().getAttribute('rel')) ?? '', /nofollow/i);
  }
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
  await context.close();
  const spanish = await harness(browser, {
    locale: 'es-ES',
    respond(req, origin, path) {
      if (origin === 'https://api.syra.fm' && req.method() === 'GET')
        return { json: responses[path] ?? {} };
    },
  });
  await spanish.page.goto(listener);
  await spanish.page
    .getByText(/^Buen(os días|as tardes|as noches)$/)
    .first()
    .waitFor();
  await spanish.page.goto(`${listener}/search?q=Forest`);
  await spanish.page
    .getByRole('button', { name: 'Reproducir Forest Rain', exact: true })
    .first()
    .waitFor();
  await spanish.page.goto(`${listener}/track/song`);
  await spanish.page
    .getByRole('button', { name: 'Guardar en tu biblioteca', exact: true })
    .first()
    .waitFor();
  assert.deepEqual(spanish.failures, []);
  await spanish.context.close();
  console.log('PASS Spanish labels and translated playback action with track title');
  // Oxy has no Urdu account catalog in the pinned package. Exercise the
  // English fallback inside its lazy sign-in sheet on an Urdu page.
  const urdu = await harness(browser, {
    locale: 'ur-PK',
    respond(req, origin, path) {
      if (origin === 'https://api.syra.fm' && req.method() === 'GET')
        return { json: responses[path] ?? {} };
    },
  });
  await urdu.page.goto(`${listener}/track/song`);
  await urdu.page.getByRole('button', { name: 'Play', exact: true }).first().click();
  await urdu.page.getByRole('dialog').getByText('Use your Oxy account').waitFor();
  assert.deepEqual(urdu.failures, []);
  await urdu.context.close();
  console.log('PASS fallback in a lazy Oxy account panel');
  await listenerLayout(browser);
  await authenticated(browser);
  await startup(browser, listener, false);
  await startup(browser, studio, false);
  await startup(browser, listener, true);
  console.log(
    'PASS analytics failures do not interrupt launch and a missing entry still triggers recovery',
  );
} finally {
  await browser.close();
}
