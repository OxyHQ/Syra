import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

import { listener, studio, catalog, track, podcast, episodes, harness } from './fixtures.mjs';
import { listenerLayout } from './listener.mjs';
import { authenticated } from './authenticated.mjs';
const responses = {
  '/api/podcasts/show': {
    data: { podcast, episodes, persons: [{ name: 'Radio host', linkedArtistId: 'host' }] },
  },
  '/api/search': { results: catalog, counts: { total: 1 } },
  '/api/tracks/song': track,
  '/api/browse/popular/tracks': catalog,
  '/api/podcasts': { podcasts: [podcast] },
  '/api/rooms': { rooms: [{ id: 'room', title: 'Open mic' }] },
};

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
  await button('Play One').click();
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
  const rect = await next.boundingBox();
  assert.ok(
    rect && rect.x >= 0 && rect.x + rect.width <= page.viewportSize().width,
    'clipped next button',
  );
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
} finally {
  await browser.close();
}
