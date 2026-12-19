import assert from 'node:assert/strict';
import { returningDevice } from './authenticated.mjs';
import { harness, listener, track } from './fixtures.mjs';

const upload = { ...track, kind: 'upload', title: 'My recording' };
const episode = { id: 'episode', title: 'First episode', duration: 75, source: 'syra' };

// Exercise Syra's actual resolver, decoder, cursor and account observer in one document.
// The device server may elect a second account when the first one signs out.
async function session(browser, respond) {
  const first = returningDevice();
  const second = returningDevice(Date.now(), 'other');
  let active = first;
  const state = () => ({
    deviceId: 'offline',
    activeAccountId: active.user.id,
    accounts: [{ accountId: active.user.id, sessionId: 'local' }],
  });
  const app = await harness(browser, {
    storageState: first.storageState,
    async respond(req, origin, path) {
      const headers = await req.allHeaders();
      const authorized = (who) => headers.authorization === `Bearer ${who.nonce}`;
      if (origin === 'https://api.oxy.so') {
        if (path === '/session/device/token') {
          return {
            json: {
              data: {
                accessToken: active.nonce,
                expiresAt: active.expiresAt,
                nextDeviceSecret: crypto.randomUUID(),
                state: state(),
              },
            },
          };
        }
        if (path === '/session/device/signout') {
          assert.ok(authorized(first));
          assert.deepEqual(req.postDataJSON(), { accountId: first.user.id });
          active = second;
          return { json: { state: state() } };
        }
        if (path === '/users/me') return { json: active.user };
        if (path.startsWith('/auth/oauth/client'))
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
        return;
      }
      if (origin !== 'https://api.syra.fm') return;
      if (
        path.startsWith('/api/library') ||
        path.startsWith('/api/profile') ||
        path.startsWith('/api/queue') ||
        path.includes('/stream') ||
        req.method() !== 'GET'
      ) {
        assert.ok(authorized(active), 'a private request must use the active account');
      }
      return respond(req, path, active === first);
    },
  });
  const { page } = app;
  const button = (name) => page.getByRole('button', { name, exact: true });
  const played = (name) =>
    page.waitForFunction((file) => {
      const audible = [...document.querySelectorAll('video, audio')].filter(
        (el) => !el.paused && !el.muted && !el.error,
      );
      return (
        audible.length === 1 && audible[0].currentSrc.endsWith(file) && audible[0].currentTime > 0
      );
    }, name);
  return { ...app, button, played };
}

async function reordered(browser, shuffle) {
  const positions = [];
  let queue = { current: 2, tracks: [track, upload, track] };
  const { page, context, failures, button, played } = await session(browser, (req, path) => {
    switch (`${req.method()} ${path}`) {
      case 'GET /api/queue':
        return { json: queue };
      case 'PUT /api/queue/current':
        queue.current = req.postDataJSON().index;
        positions.push(queue.current);
        return { json: { queue, currentIndex: queue.current } };
      case 'PUT /api/queue': {
        const edit = req.postDataJSON();
        queue = {
          current: edit.current,
          tracks: edit.refs.map((ref) => (ref.kind === 'track' ? track : upload)),
        };
        return { json: { queue } };
      }
      case 'GET /api/stream/song':
        return { json: { url: 'https://media.test/song.wav' } };
      case 'GET /api/uploads/song/stream':
        return { json: { url: 'https://media.test/private.wav' } };
      case 'POST /api/library/recently-played':
        return { json: { ok: true } };
    }
  });
  try {
    const next = async () => {
      const saved = page.waitForResponse(
        (r) => r.url().endsWith('/api/queue/current') && r.request().method() === 'PUT',
      );
      await button('Next track').click();
      assert.ok((await saved).ok());
    };
    await page.goto(`${listener}/library/queue`);
    await button('Play Forest Rain').last().click();
    await played('song.wav');
    await button('Move up 3').click();
    await button('Remove 3').waitFor();
    assert.equal(await button('Remove 2').count(), 0);
    assert.equal(queue.current, 1);
    assert.deepEqual(queue.tracks, [track, track, upload]);
    if (shuffle) {
      // The first shuffled row stays at 1. Force the remaining draws to keep [0, 2].
      const random = await page.evaluateHandle(() => Math.random);
      try {
        await page.evaluate(() => {
          Math.random = () => 0;
        });
        await button('Shuffle · Off').click();
        await button('Shuffle · On').waitFor();
      } finally {
        await page.evaluate((original) => {
          Math.random = original;
        }, random);
        await random.dispose();
      }
      await next();
      await button('Remove 2').waitFor();
      await played('song.wav');
      assert.deepEqual(positions, [2, 0]);
    }
    await next();
    await played('private.wav');
    assert.deepEqual(positions, shuffle ? [2, 0, 2] : [2, 2]);
    assert.deepEqual(failures, []);
  } finally {
    await context.close();
  }
}

async function retry(browser) {
  let attempts = 0;
  let records = 0;
  const { context, page, button, played, failures } = await session(browser, (_req, path) => {
    switch (path) {
      case '/api/tracks/song':
        return { json: track };
      case '/api/library':
        return { json: { likedTracks: [] } };
      case '/api/stream/song':
        attempts++;
        if (attempts === 1) return { status: 403, json: { error: 'unavailable' } };
        if (attempts === 2) return { json: { url: 'http://disallowed.invalid/media.wav' } };
        if (attempts === 3)
          return {
            json: {
              url: 'https://media.test/expired.wav',
              expiresAt: new Date(Date.now() - 1000).toISOString(),
            },
          };
        return { json: { url: 'https://media.test/fresh.wav' } };
      case '/api/library/recently-played':
        records++;
        return { json: { ok: true } };
    }
  });
  const requests = [];
  page.on('request', (req) => {
    if (req.resourceType() === 'media') requests.push(new URL(req.url()).pathname);
  });
  await page.route('https://media.test/expired.wav', (route) =>
    route.fulfill({
      status: 403,
      headers: { 'access-control-allow-origin': '*' },
      body: '',
    }),
  );
  try {
    await page.goto(`${listener}/track/song`);
    await button('Save to your library').waitFor();
    const play = button('Play').first();
    await play.click();
    await page.getByText('Could not start playback', { exact: true }).first().waitFor();
    await play.click();
    await page.getByText('Invalid audio address', { exact: true }).first().waitFor();
    assert.deepEqual(requests, []);
    await play.click();
    await page.waitForFunction(() => document.querySelector('audio, video')?.error);
    assert.equal(records, 0);
    assert.deepEqual(requests, ['/expired.wav']);
    const recorded = page.waitForResponse(
      (r) => r.url().endsWith('/api/library/recently-played') && r.request().method() === 'POST',
    );
    await play.click();
    await played('fresh.wav');
    await recorded;
    assert.equal(records, 1);
    assert.equal(attempts, 4);
    assert.deepEqual(failures, []);
  } finally {
    await context.close();
  }
}

async function accountSwitch(browser) {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const writes = [];
  const { page, context, failures, button, played } = await session(
    browser,
    async (req, path, first) => {
      if (req.method() !== 'GET') {
        writes.push({ path, first });
        return { json: { ok: true } };
      }
      switch (path) {
        case '/api/episodes/episode':
          return { json: { data: { episode } } };
        case '/api/podcasts/episodes/episode/stream':
          return { json: { data: { url: 'https://media.test/episode.wav' } } };
        case '/api/library/tracks':
          return { json: { tracks: [track] } };
        case '/api/profile/settings/me':
          return {
            json: {
              data: {
                oxyUserId: first ? 'fixture' : 'other',
                privacy: { profileVisibility: first ? 'private' : 'public' },
              },
            },
          };
        case '/api/stream/song':
          if (first) await pending;
          return {
            json: { url: first ? 'https://media.test/stale.wav' : 'https://media.test/new.wav' },
          };
      }
    },
  );
  let stale = 0;
  let documents = 0;
  page.on('request', (req) => {
    if (req.url().endsWith('/stale.wav')) stale++;
    if (req.resourceType() === 'document') documents++;
  });
  const nav = (name) => page.getByLabel(name, { exact: true }).first().click();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${listener}/episode/episode`);
    await button('Play').first().click();
    await played('episode.wav');
    const episodePlayer = await page.locator('audio, video').elementHandle();
    await nav('Liked Songs');
    const requested = page.waitForRequest(
      (r) => r.url().endsWith('/api/stream/song') && r.method() === 'GET',
    );
    await button('Play Forest Rain').first().click();
    await requested;
    await nav('Settings');
    await button('Log out').click();
    await page.waitForFunction(
      () => JSON.parse(localStorage.getItem('oxy.auth.v1'))?.userId === 'other',
    );
    await page.locator('audio, video').waitFor({ state: 'detached' });
    const staleResponse = page.waitForResponse(
      (r) => r.url().endsWith('/api/stream/song') && r.request().method() === 'GET',
    );
    release();
    assert.equal(await (await staleResponse).finished(), null);
    await nav('Liked Songs');
    await button('Play Forest Rain').first().waitFor();
    assert.equal(await page.locator('audio, video').count(), 0);
    assert.deepEqual(writes, []);
    const history = page.waitForResponse(
      (r) => r.url().endsWith('/api/library/recently-played') && r.request().method() === 'POST',
    );
    await button('Play Forest Rain').first().click();
    await played('new.wav');
    await history;
    assert.ok(await episodePlayer.evaluate((el) => el.paused && !el.isConnected));
    await button('Pause').first().click();
    assert.equal(documents, 1);
    assert.equal(stale, 0);
    assert.deepEqual(writes, [{ path: '/api/library/recently-played', first: false }]);
    assert.deepEqual(failures, []);
  } finally {
    release();
    await context.close();
  }
}

export async function playbackParity(browser) {
  await reordered(browser, false);
  await reordered(browser, true);
  console.log('PASS next after moving a duplicate and deterministic shuffled traversal');
  await retry(browser);
  console.log(
    'PASS resolver refusal, disallowed URL and expired audio followed by an explicit retry',
  );
  await accountSwitch(browser);
  console.log('PASS a late stream after an account switch cannot start audio or write progress');
}
