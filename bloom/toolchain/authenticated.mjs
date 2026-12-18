import assert from 'node:assert/strict';
import { listener, studio, track, podcast, harness, waveform } from './fixtures.mjs';

// Start from a returning device in a fresh browser profile, using the real Oxy boot path.
// These short-lived fixture values exist only in the intercepted browser context.
export async function authenticated(browser) {
  const user = { id: 'fixture', username: 'listener', name: { displayName: 'Listener' } };
  const claims = Buffer.from(
    JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url');
  const nonce = ['offline', claims, crypto.randomUUID()].join('.');
  const expiresAt = new Date(Date.now() + 3600000).toISOString();
  const storageState = {
    cookies: [],
    origins: [listener, studio].map((origin) => ({
      origin,
      localStorage: [
        {
          name: 'oxy.auth.v1',
          value: JSON.stringify({
            userId: user.id,
            sessionId: 'local',
            deviceId: 'offline',
            deviceSecret: crypto.randomUUID(),
          }),
        },
        { name: 'oxy.auth.token.v1', value: JSON.stringify({ accessToken: nonce, expiresAt }) },
      ],
    })),
  };
  const episode = {
    id: 'episode',
    title: 'First episode',
    duration: 75,
    source: 'syra',
    podcastTitle: podcast.title,
  };
  const likes = new Set();
  const history = [];
  let progress;
  let failWrite = false;
  const audio = waveform(1);
  let target;
  const published = [];
  const requests = [];
  const queue = [];
  const edits = [];
  const jobs = [];
  const playlists = [
    { id: 'read-only', name: 'Other', ownerOxyUserId: 'other' },
    { id: 'mine', name: 'Favourites', ownerOxyUserId: user.id },
  ];
  const { context, page, failures } = await harness(browser, {
    storageState,
    async respond(req, origin, path) {
      const method = req.method();
      const headers = await req.allHeaders();
      if (origin === 'https://api.oxy.so') {
        if (path.startsWith('/auth/oauth/client/'))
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
        if (path === '/session/device/signout') {
          assert.equal(method, 'POST');
          assert.ok(headers.authorization === `Bearer ${nonce}`);
          assert.deepEqual(req.postDataJSON(), { accountId: user.id });
          return { json: { state: { accounts: [] } } };
        }
        if (path === '/users/me') return { json: user };
        return;
      }
      if (origin === 'https://storage.test') {
        assert.equal(method, 'PUT');
        assert.equal(path, `/${target.uploadId}`);
        assert.equal(headers.authorization, undefined);
        assert.equal(headers.cookie, undefined);
        assert.equal(headers['content-type'], 'audio/wav');
        assert.ok(req.postDataBuffer()?.equals(audio));
        if (failWrite) return { status: 403, body: '' };
        target.stored = true;
        return { status: 200, body: '' };
      }
      assert.equal(origin, 'https://api.syra.fm');
      const key = `${method} ${path}`;
      assert.ok(headers.authorization === `Bearer ${nonce}`, 'missing fixture bearer');
      switch (key) {
        case 'POST /api/queue/add': {
          const edit = req.postDataJSON();
          assert.deepEqual(edit.refs, [{ kind: 'track', id: 'song' }]);
          queue.push(edit.position);
          return { json: { queue: { current: 0, tracks: [track] }, added: 1 } };
        }
        case 'GET /api/queue':
          return {
            json: {
              tracks: queue.map(() => track),
              current: 0,
              total: queue.length,
              previous: [],
              next: [],
            },
          };
        case 'GET /api/playlists':
          return { json: { playlists } };
        case 'POST /api/playlists/mine/tracks':
          edits.push(req.postDataJSON());
          return { json: { added: 1, skipped: 0 } };
        case 'GET /api/lyrics/song':
          return {
            json: {
              trackId: 'song',
              synced: true,
              lines: [{ text: 'Fixture verse', timeMs: 18000 }],
              source: 'Local',
            },
          };
        case 'GET /api/tracks/song':
          return { json: track };
        case 'GET /api/library':
          return { json: { likedTracks: [...likes] } };
        case 'POST /api/library/tracks/song/like':
          likes.add('song');
          return { json: { ok: true } };
        case 'POST /api/library/tracks/song/unlike':
          if (failWrite) return { status: 400, json: { error: 'rejected' } };
          likes.delete('song');
          return { json: { ok: true } };
        case 'GET /api/library/tracks':
          return { json: { tracks: likes.has('song') ? [track] : [] } };
        case 'GET /api/stream/song':
          return { json: { url: 'https://media.test/song.wav' } };
        case 'POST /api/library/recently-played':
          history.push(req.postDataJSON());
          return { json: { ok: true } };
        case 'GET /api/episodes/episode':
          return {
            json: {
              data: {
                episode,
                progressSec: headers.authorization ? progress?.positionSec : undefined,
              },
            },
          };
        case 'GET /api/podcasts/episodes/episode/stream':
          return { json: { data: { url: 'https://media.test/episode.wav' } } };
        case 'PUT /api/episodes/episode/progress':
          progress = req.postDataJSON();
          return { json: { ok: true, ...progress } };
        case 'GET /api/episodes/continue':
          return {
            json: {
              data: [
                { episode, progressSec: progress.positionSec, durationSec: 75, completed: false },
              ],
            },
          };
        case 'GET /api/uploads':
          return {
            json: {
              uploads: published
                .filter((entry) => entry.path === '/api/uploads')
                .map(({ fields }) => ({ id: 'private', kind: 'upload', title: fields.title })),
            },
          };
        case 'GET /api/uploads/private/stream':
          return { json: { url: 'https://media.test/private.wav' } };
        case 'GET /api/artists/me':
          return { json: { id: 'artist' } };
        case 'POST /api/audio-uploads': {
          const fields = req.postDataJSON();
          assert.equal(fields.sizeBytes, audio.length);
          assert.equal(fields.mimeType, 'audio/wav');
          const uploadId = crypto.randomUUID();
          target = { uploadId, purpose: fields.purpose, stored: false };
          return {
            json: {
              uploadId,
              url: `https://storage.test/${uploadId}`,
              method: 'PUT',
              headers: { 'Content-Type': fields.mimeType },
              maxBytes: audio.length,
              expiresAt,
            },
          };
        }
        case 'POST /api/uploads':
        case 'POST /api/tracks/upload':
        case 'POST /api/podcasts/show/episodes':
          assert.ok(target.stored);
          published.push({ path, fields: req.postDataJSON() });
          return { json: { ok: true } };
        case 'GET /api/podcasts/mine':
          return { json: { data: requests.length ? [podcast] : [] } };
        case 'POST /api/podcasts':
          requests.push(req.postDataJSON());
          return { json: { data: podcast } };
        case 'GET /api/podcasts/show':
          return {
            json: { data: { podcast: { ...podcast, description: 'Short' }, episodes: [episode] } },
          };
        case 'GET /api/podcasts/show/generations':
          return { json: { data: jobs } };
        case 'POST /api/podcasts/show/episodes/generate':
          requests.push(req.postDataJSON());
          jobs.unshift({ episodeId: 'generated', topic: 'Syra', status: 'queued', progress: 0 });
          return { status: 202, json: { data: { episode, generation: jobs[0] } } };
        default:
          throw new Error(`unexpected ${key}`);
      }
    },
  });
  const button = (name) => page.getByRole('button', { name, exact: true }).first();
  const visible = (text) => page.getByText(text, { exact: true }).first().waitFor();
  const played = (name, position = 0) =>
    page.waitForFunction(
      ([file, start]) =>
        Array.from(document.querySelectorAll('video, audio')).some(
          (el) => el.currentSrc.endsWith(file) && !el.paused && !el.error && el.currentTime > start,
        ),
      [name, position],
    );
  const submitted = (path) =>
    page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() !== 'OPTIONS');
  async function upload(purpose, path, extra = {}) {
    await page.getByPlaceholder('Title').fill('Fixture');
    const chooser = page.waitForEvent('filechooser');
    await button('Choose audio files').click();
    await (await chooser).setFiles({ name: 'clip.wav', mimeType: 'audio/wav', buffer: audio });
    const before = published.length;
    if (purpose === 'locker') {
      failWrite = true;
      await button('Upload 1 file').click();
      await visible('Upload failed. Check your library before trying again.');
      assert.equal(published.length, before);
      failWrite = false;
    }
    await button('Upload 1 file').click();
    await visible('Upload finished.');
    assert.equal(target.purpose, purpose);
    assert.equal(published.length, before + 1);
    assert.deepEqual(published.at(-1), {
      path,
      fields: { uploadId: target.uploadId, title: 'Fixture', fileName: 'clip.wav', ...extra },
    });
  }
  try {
    await page.goto(`${listener}/track/song`);
    await button('Save to your library').click();
    await button('Remove from your library').waitFor();
    await page.reload();
    await button('Remove from your library').waitFor();
    failWrite = true;
    await button('Remove from your library').click();
    await visible('Could not update your library.');
    failWrite = false;
    await page.goto(`${listener}/library/liked`);
    await button('Play Forest Rain').waitFor();
    await page.goto(`${listener}/track/song`);
    await button('Remove from your library').click();
    await button('Save to your library').waitFor();
    assert.equal(likes.size, 0);
    const logged = submitted('/library/recently-played');
    await button('Play').click();
    await played('song.wav');
    await logged;
    assert.deepEqual(history, [{ trackId: 'song' }]);
    console.log('PASS library persistence, rejected write, signed music and history');
    await button('Play next').click();
    await visible('Added to queue');
    await button('Next track').waitFor();
    await button('Add to playlist').click();
    await button('Favourites').waitFor();
    assert.equal(await button('Other').count(), 0);
    await button('Favourites').click();
    await visible('Success · Favourites');
    assert.deepEqual(edits, [{ trackIds: ['song'] }]);
    await button('Lyrics').click();
    await button('Play from: Fixture verse').click();
    await played('song.wav', 17);
    await page.goto(`${listener}/library/queue`);
    await button('Play Forest Rain').waitFor();
    assert.deepEqual(queue, ['next']);
    await button('Shuffle · Off').click();
    await button('Repeat · Off').click();
    await page.reload();
    await button('Shuffle · On').waitFor();
    assert.equal(
      await page.locator('audio, video').count(),
      0,
      'restoring preferences must not start a decoder',
    );
    await button('Repeat · All').click();
    await button('Repeat · One song').click();
    await button('Shuffle · On').click();
    await button('Repeat · Off').waitFor();
    console.log('PASS queue persistence, editor permissions and synchronized lyric seeking');
    await page.goto(`${listener}/episode/episode`);
    await button('Play').click();
    await played('episode.wav');
    const slider = page.locator('.bl-slider-track').first();
    await slider.waitFor();
    const box = await slider.boundingBox();
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height / 2);
    await played('episode.wav', 25);
    const saved = submitted('/episode/progress');
    await button('Pause').click();
    await saved;
    assert.ok(progress.positionSec > 25 && progress.positionSec < 40);
    assert.equal(progress.durationSec, 75);
    assert.equal(progress.completed, false);
    await page.reload();
    await button('Resume').click();
    await played('episode.wav', progress.positionSec - 1);
    console.log('PASS signed episode, seek, save and resume on reload');
    await page.goto(`${listener}/library`);
    await button('Play First episode').click();
    await played('episode.wav', progress.positionSec - 1);
    await page.goto(`${listener}/upload`);
    await upload('locker', '/api/uploads', { destination: 'private' });
    await page.goto(`${listener}/library/uploads`);
    await button('Play Fixture').click();
    await played('private.wav');
    assert.deepEqual(history, [{ trackId: 'song' }]);
    await page.goto(`${listener}/settings`);
    await button('Log out').click();
    await button('Sign in').waitFor();
    await page.goto(`${listener}/library/liked`);
    await visible('Sign in with your Oxy account to continue.');
    assert.equal(await button('Play Forest Rain').count(), 0);
    console.log('PASS logout removes access to private library');
    await page.goto(`${studio}/music/upload`);
    await upload('track', '/api/tracks/upload', { artistId: 'artist' });
    await page.goto(`${studio}/`);
    await button('New podcast').click();
    await page.getByPlaceholder('Title').fill(podcast.title);
    await page.getByPlaceholder('Description').fill('Show notes');
    await button('Create private podcast').click();
    await page.waitForURL(`${studio}/podcasts/show`);
    assert.deepEqual(requests, [
      { title: podcast.title, description: 'Show notes', visibility: 'private' },
    ]);
    await button('Upload episode').click();
    await upload('episode', '/api/podcasts/show/episodes');
    await page.goto(`${studio}/`);
    await visible(podcast.title);
    await page.getByText(podcast.title, { exact: true }).first().click();
    await button('Generate episode').click();
    await page.getByPlaceholder('Show description').waitFor();
    assert.ok(await button('Generate episode').isDisabled());
    await page.getByPlaceholder('Show description').fill('A show about music');
    await button('interview').click();
    await page.getByPlaceholder('Title').fill('Intro');
    await page.getByPlaceholder('Topic').fill('Syra');
    await page.getByPlaceholder('Notes').fill('Fixture notes');
    await button('Generate episode').click();
    await visible('Generation requested.');
    assert.deepEqual(requests[1], {
      topic: 'Syra',
      notes: 'Fixture notes',
      format: 'interview',
      title: 'Intro',
      brief: 'A show about music',
    });
    await visible('queued · 0%');
    jobs[0].progress = 55;
    jobs[0].status = 'recording';
    await button('Refresh history').click();
    await visible('recording · 55%');
    await page.reload();
    await visible('recording · 55%');
    assert.equal(await page.getByPlaceholder('Show description').count(), 0);
    assert.equal(requests.length, 2);
    assert.ok(await button('Generate episode').isEnabled());
    console.log(
      'PASS private locker, rejected PUT, Studio track, private show, episode and generation',
    );
  } catch (error) {
    console.warn((await page.locator('body').innerText()).slice(0, 300), failures);
    throw error;
  } finally {
    await context.close();
  }
  assert.deepEqual(failures, []);
}
