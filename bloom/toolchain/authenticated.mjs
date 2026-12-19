import assert from 'node:assert/strict';
import { listener, studio, track, podcast, harness, waveform } from './fixtures.mjs';

export function returningDevice(now = Date.now(), id = 'fixture') {
  const user = { id, username: 'listener', name: { displayName: 'Listener' } };
  const claims = Buffer.from(
    JSON.stringify({ sub: user.id, exp: Math.floor(now / 1000) + 3600 }),
  ).toString('base64url');
  const nonce = ['offline', claims, crypto.randomUUID()].join('.');
  const expiresAt = new Date(now + 3600000).toISOString();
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
  return { user, storageState, nonce, expiresAt };
}

// Start from a returning device in a fresh browser profile, using the real Oxy boot path.
// These short-lived fixture values exist only in the intercepted browser context.
export async function authenticated(browser) {
  const { user, storageState, nonce, expiresAt } = returningDevice();
  // Only the listener starts with an expired access token. Its synthetic
  // device credential must restore the session before the first private read.
  const stale = returningDevice(Date.now() - 7200000);
  const stored = storageState.origins.find((item) => item.origin === listener).localStorage;
  stored.find((item) => item.name === 'oxy.auth.token.v1').value = JSON.stringify({
    accessToken: stale.nonce,
    expiresAt: stale.expiresAt,
  });
  let renewals = 0;
  const rotated = crypto.randomUUID();
  const episode = {
    id: 'episode',
    title: 'First episode',
    duration: 75,
    source: 'syra',
    podcastTitle: podcast.title,
    chapters: { url: 'https://publisher.test/chapters.json?show=1', type: 'application/json' },
    transcripts: [
      { url: 'https://publisher.test/script', type: 'text/plain', language: 'es' },
      { url: 'file:///unavailable', type: 'text/plain' },
    ],
  };
  let chapterReads = 0;
  const likes = new Set();
  const history = [];
  let progress;
  let failWrite = false;
  const audio = waveform(1);
  let target;
  const published = [];
  const requests = [];
  const cover = Buffer.from(
    await Bun.file(new URL('../studio/assets/brand/icon.png', import.meta.url)).arrayBuffer(),
  );
  const music = [];
  let disabled = false;
  let covers = 0;
  const deletions = [];
  const show = {
    ...podcast,
    description: 'Short',
    source: 'syra',
    status: 'active',
    visibility: 'private',
    ownerOxyUserId: user.id,
  };
  const queue = [];
  const file = { ...track, kind: 'upload', title: 'My recording' };
  const listContext = { type: 'album', id: 'first' };
  let savedQueue = { current: 2, tracks: [track, file, track], context: listContext };
  const queueChanges = [];
  const edits = [];
  const jobs = [];
  const privacy = {
    profileVisibility: 'public',
    showContactInfo: false,
    showOnlineStatus: true,
    hiddenWords: ['fixture'],
  };
  const privacyEdits = [];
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
        if (path === '/session/device/token') {
          assert.equal(method, 'POST');
          assert.equal(req.postDataJSON().deviceId, 'offline');
          if (renewals === 1) {
            assert.ok(
              req.postDataJSON().deviceSecret === rotated,
              'use the rotated fixture on reload',
            );
          }
          renewals++;
          return {
            json: {
              data: {
                accessToken: nonce,
                expiresAt,
                nextDeviceSecret: renewals === 1 ? rotated : crypto.randomUUID(),
                state: {
                  deviceId: 'offline',
                  activeAccountId: user.id,
                  accounts: [{ accountId: user.id, sessionId: 'local' }],
                },
              },
            },
          };
        }
        if (path === '/session/device/signout') {
          assert.equal(method, 'POST');
          assert.ok(headers.authorization === `Bearer ${nonce}`);
          assert.deepEqual(req.postDataJSON(), { accountId: user.id });
          return { json: { state: { accounts: [] } } };
        }
        if (path === '/users/me') return { json: user };
        return;
      }
      if (origin === 'https://publisher.test') {
        assert.equal(req.url(), 'https://publisher.test/chapters.json?show=1');
        assert.equal(method, 'GET');
        assert.equal(headers.authorization, undefined);
        assert.equal(headers.cookie, undefined);
        chapterReads++;
        return {
          json: {
            chapters: [
              { startTime: -2 },
              { startTime: 0, title: 'Opening' },
              { startTime: 9, title: 'Interview' },
              { startTime: 76 },
            ],
          },
        };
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
        case 'GET /api/profile/settings/me':
          return { json: { data: { oxyUserId: user.id, privacy } } };
        case 'PUT /api/profile/settings': {
          const patch = req.postDataJSON();
          if (failWrite) return { status: 400, json: { error: 'rejected' } };
          privacyEdits.push(patch);
          Object.assign(privacy, patch.privacy);
          return { json: { data: { oxyUserId: user.id, privacy } } };
        }
        case 'GET /api/queue':
          return {
            json: { ...savedQueue, total: savedQueue.tracks.length, previous: [], next: [] },
          };
        case 'PUT /api/queue/current':
          savedQueue.current = req.postDataJSON().index;
          return { json: { queue: savedQueue, currentIndex: savedQueue.current } };
        case 'PUT /api/queue': {
          const edit = req.postDataJSON();
          queueChanges.push(edit);
          if (failWrite) return { status: 400, json: { error: 'refused' } };
          assert.deepEqual(edit.context, listContext);
          savedQueue = {
            current: edit.current,
            context: edit.context,
            tracks: edit.refs.map((ref) => (ref.kind === 'track' ? track : file)),
          };
          return { json: { queue: savedQueue } };
        }
        case 'DELETE /api/queue/clear':
          savedQueue = { current: -1, tracks: [] };
          return { status: 204 };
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
                persons: [
                  { name: 'Author', displayName: 'Ada', username: 'ada', role: 'Host' },
                  { name: 'Guest', personId: 'guest' },
                  { name: 'Producer', personId: '../private' },
                ],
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
        case 'GET /api/uploads/song/stream':
        case 'GET /api/uploads/private/stream':
          return { json: { url: 'https://media.test/private.wav' } };
        case 'GET /api/artists/me':
          return music.length
            ? { json: { id: 'artist', uploadsDisabled: disabled } }
            : { status: 404, json: {} };
        case 'POST /api/artists/register':
          music.push(req.postDataJSON());
          return { json: { id: 'artist', name: 'Berlin' } };
        case 'GET /api/artists/me/dashboard':
          return {
            json: {
              artist: { id: 'artist', name: 'Berlin' },
              totalTracks: 0,
              totalAlbums: music.length - 1,
            },
          };
        case 'GET /api/artists/me/insights':
          return { json: { totalPlays: 5, monthlyListeners: 3, followers: 2 } };
        case 'POST /api/images/upload': {
          const bytes = req.postDataBuffer();
          assert.ok(bytes.includes('name="image"'));
          assert.ok(bytes.includes(cover));
          covers++;
          return { status: 201, json: { id: 'art' } };
        }
        case 'POST /api/albums':
          music.push(req.postDataJSON());
          return { status: 201, json: { id: 'album', ...req.postDataJSON() } };
        case 'GET /api/artists/artist/albums':
          return {
            json: {
              albums: [
                { ...music[1], id: 'album' },
                { title: 'Different artist', id: 'other-album', artistId: 'other' },
              ],
            },
          };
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
          return {
            json: { data: requests.length && !deletions.includes('show') ? [podcast] : [] },
          };
        case 'POST /api/podcasts':
          requests.push(req.postDataJSON());
          return { json: { data: podcast } };
        case 'GET /api/podcasts/show':
          return {
            json: {
              data: { podcast: show, episodes: deletions.includes('episode') ? [] : [episode] },
            },
          };
        case 'GET /api/podcasts/other':
        case 'GET /api/podcasts/removed':
        case 'GET /api/podcasts/rss': {
          const id = path.split('/').at(-1);
          const entry = {
            ...show,
            id,
            visibility: 'public',
            source: id === 'rss' ? 'rss' : 'syra',
            status: id === 'removed' ? 'removed' : 'active',
            ownerOxyUserId: id === 'other' ? 'other' : user.id,
          };
          return { json: { data: { podcast: entry, episodes: [episode] } } };
        }
        case 'DELETE /api/episodes/episode':
          if (failWrite) return { status: 409, json: { error: 'Cannot delete' } };
          deletions.push(episode.id);
          return { json: { data: { id: episode.id, podcastId: show.id } } };
        case 'DELETE /api/podcasts/show':
          deletions.push(show.id);
          return { json: { data: { id: show.id, episodesDeleted: 0 } } };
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
  async function artwork() {
    const chooser = page.waitForEvent('filechooser');
    await button('Choose cover art').click();
    await (await chooser).setFiles({ name: 'cover.png', mimeType: 'image/png', buffer: cover });
    await visible('Cover uploaded');
  }
  async function upload(purpose, path, extra = {}) {
    await page.getByPlaceholder('Title').fill('Fixture');
    const chooser = page.waitForEvent('filechooser');
    await button('Choose audio files').click();
    await (await chooser).setFiles({ name: 'clip.wav', mimeType: 'audio/wav', buffer: audio });
    const before = published.length;
    if (purpose === 'episode') {
      const prior = target;
      await page.getByPlaceholder('Description').fill('Episode notes');
      await page.getByPlaceholder('Season').fill('2');
      await page.getByPlaceholder('Episode number').fill('1.5');
      await button('Upload 1 file').click();
      await visible('Enter a positive whole episode number.');
      assert.equal(target, prior, 'invalid metadata must stop before presign');
      await page.getByPlaceholder('Episode number').fill('3');
      await button('bonus').click();
      await page.getByRole('switch', { name: 'Explicit content' }).click();
    }
    if (purpose === 'track') {
      disabled = true;
      const prior = target;
      await button('Upload 1 file').click();
      await visible('This artist cannot upload music.');
      assert.equal(target, prior);
      disabled = false;
    }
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
    assert.equal(renewals, 1, 'restore the expired listener session');
    // Oxy confirms even a warm returning session in the background on every boot.
    const verify = page.waitForRequest('https://api.oxy.so/session/device/token');
    await page.reload();
    await verify;
    await button('Remove from your library').waitFor();
    assert.equal(renewals, 2);
    console.log('PASS expired session renewal and device rotation on reload');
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
    await button('Play My recording').click();
    await played('private.wav');
    await button('Move up 2').click();
    await button('Remove 2').waitFor();
    assert.deepEqual(queueChanges.at(-1), {
      current: 0,
      context: listContext,
      refs: [
        { kind: 'upload', id: 'song' },
        { kind: 'track', id: 'song' },
        { kind: 'track', id: 'song' },
      ],
    });
    await played('private.wav');
    assert.equal(await button('Remove 1').count(), 0);
    failWrite = true;
    await button('Remove 2').click();
    await visible('Check your connection and try again.');
    assert.equal(savedQueue.tracks.length, 3);
    failWrite = false;
    await page.reload();
    await button('Remove 2').click();
    await button('Move down 2').waitFor();
    await button('Move up 3').waitFor({ state: 'detached' });
    assert.equal(savedQueue.tracks.length, 2);
    await button('Clear queue').click();
    await button('Cancel').click();
    assert.equal(savedQueue.tracks.length, 2);
    await button('Clear queue').click();
    await button('Confirm').click();
    await visible('Nothing to show');
    assert.equal(savedQueue.tracks.length, 0);
    console.log(
      'PASS queue reorder, duplicates, failed edit, clear, modes, playlist permissions and lyrics',
    );
    await page.goto(`${listener}/episode/episode`);
    await visible('Hosts & Guests');
    await button('Ada · Host').waitFor();
    await button('Guest').waitFor();
    await visible('Producer');
    assert.equal(await button('Producer').count(), 0);
    await button('Play').click();
    await played('episode.wav');
    assert.equal(chapterReads, 0);
    await button('Chapters').click();
    await button('0:09 · Interview').click();
    await played('episode.wav', 8);
    assert.equal(chapterReads, 1);
    assert.equal(await page.getByText(/Untitled chapter/).count(), 0);
    assert.equal(await page.getByText('View transcript').count(), 0);
    await visible('Transcript (es)');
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
    console.log(
      'PASS signed episode, isolated chapters, transcript, seek, save and resume on reload',
    );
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
    await button('Private').click();
    failWrite = true;
    await button('Save').click();
    await visible('Failed to update privacy settings.');
    assert.equal(privacy.profileVisibility, 'public');
    failWrite = false;
    await button('Save').click();
    await visible('Success');
    assert.deepEqual(privacyEdits, [{ privacy: { profileVisibility: 'private' } }]);
    await page.reload();
    await button('Private').waitFor();
    assert.ok(await button('Private').isDisabled());
    assert.ok(await button('Save').isDisabled());
    await button('Light').click();
    await button('Language').click();
    await button('Español').click();
    await button('Idioma').waitFor();
    await page.reload();
    await button('Idioma').waitFor();
    assert.ok(await button('Claro').isDisabled());
    await button('Oscuro').click();
    await button('Idioma').click();
    await button('English').click();
    await button('Language').waitFor();
    assert.ok(await button('Dark').isDisabled());
    console.log('PASS scoped privacy changes, refusal and persisted appearance and language');
    await button('Log out').click();
    await button('Sign in').waitFor();
    await page.goto(`${listener}/library/liked`);
    await visible('Sign in with your Oxy account to continue.');
    assert.equal(await button('Play Forest Rain').count(), 0);
    console.log('PASS logout removes access to private library');
    await page.goto(`${studio}/music/upload`);
    await button('Register an artist').click();
    await page.getByPlaceholder('Artist name').fill('Berlin');
    await page.getByPlaceholder('Bio').fill('Instrumental');
    await page.getByPlaceholder('Genres separated by commas').fill('Jazz, Rock');
    await artwork();
    await button('Register').click();
    await visible('Berlin');
    await button('New album').click();
    await page.getByPlaceholder('Title').fill('Concert');
    await page.getByPlaceholder('Release date (YYYY-MM-DD)').fill('2026-12-10');
    await page.getByPlaceholder('Genres separated by commas').fill('Jazz');
    await page.getByPlaceholder('Record label').fill('Local');
    await button('ep').click();
    await button('Create album').click();
    await visible('Select cover art and a release date for your artist profile.');
    assert.equal(music.length, 1);
    await artwork();
    await button('Create album').click();
    await visible('Berlin');
    assert.deepEqual(music, [
      { name: 'Berlin', bio: 'Instrumental', image: 'art', genres: ['Jazz', 'Rock'] },
      {
        title: 'Concert',
        artistId: 'artist',
        coverArt: 'art',
        releaseDate: '2026-12-10',
        genre: ['Jazz'],
        label: 'Local',
        type: 'ep',
        isExplicit: false,
      },
    ]);
    await button('Insights').click();
    await visible('5 plays');
    await visible('3 listeners');
    await visible('2 followers');
    disabled = true;
    await page.goto(`${studio}/music/upload`);
    await visible('This artist cannot upload music.');
    assert.equal(await button('Choose audio files').count(), 0);
    disabled = false;
    await page.reload();
    await button('Concert').click();
    assert.equal(await button('Different artist').count(), 0);
    await page.getByPlaceholder('Genres separated by commas').fill('Jazz');
    await page.getByRole('switch', { name: 'Explicit content' }).click();
    await artwork();
    await upload('track', '/api/tracks/upload', {
      artistId: 'artist',
      albumId: 'album',
      genre: ['Jazz'],
      isExplicit: true,
      coverArt: 'art',
    });
    assert.equal(covers, 3);
    console.log(
      'PASS artist registration, album, insights, multipart art, album choice and upload permissions',
    );
    await page.goto(`${studio}/`);
    await button('New podcast').click();
    await page.getByPlaceholder('Title').fill(podcast.title);
    await page.getByPlaceholder('Description').fill('Show notes');
    await page.getByPlaceholder('Author').fill('Host');
    await page.getByPlaceholder('Language code').fill('es');
    await page.getByPlaceholder('Categories separated by commas').fill('Music, , Arts ');
    await page.getByRole('switch', { name: 'Serial show' }).click();
    await button('unlisted').click();
    await visible('Anyone with the link can listen.');
    await button('private').click();
    await button('Create private podcast').click();
    await page.waitForURL(`${studio}/podcasts/show`);
    assert.deepEqual(requests, [
      {
        title: podcast.title,
        description: 'Show notes',
        visibility: 'private',
        type: 'serial',
        author: 'Host',
        language: 'es',
        categories: ['Music', 'Arts'],
        explicit: false,
        aiGenerated: false,
      },
    ]);
    await button('Upload episode').click();
    await upload('episode', '/api/podcasts/show/episodes', {
      description: 'Episode notes',
      season: 2,
      episodeNumber: 3,
      episodeType: 'bonus',
      explicit: true,
      aiGenerated: false,
    });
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
      'PASS private locker, rejected PUT, Studio track, private show, episode metadata and generation',
    );
    for (const id of ['other', 'removed', 'rss']) {
      await page.goto(`${studio}/podcasts/${id}`);
      await visible(episode.title);
      for (const action of [
        'Delete show',
        'Delete episode First episode',
        'Generate episode',
        'Upload episode',
      ]) {
        assert.equal(await button(action).count(), 0);
      }
      assert.equal(await button('Copy RSS link').count(), id === 'other' ? 1 : 0);
      for (const destination of ['upload', 'generate']) {
        await page.goto(`${studio}/podcasts/${id}/${destination}`);
        await visible('You cannot edit this show.');
        assert.equal(await button('Choose audio files').count(), 0);
        assert.equal(await button('Generate episode').count(), 0);
      }
    }
    await page.goto(`${studio}/podcasts/show`);
    await button('Delete show').click();
    await visible('Delete “Test radio”?');
    await button('Cancel').click();
    assert.equal(await button('Copy RSS link').count(), 0);
    assert.deepEqual(deletions, []);
    failWrite = true;
    await button('Delete episode First episode').click();
    await button('Delete forever').click();
    await visible('Could not confirm deletion. Refresh before retrying.');
    assert.deepEqual(deletions, []);
    failWrite = false;
    await page.reload();
    await button('Delete episode First episode').click();
    await visible('Delete “First episode”?');
    await button('Delete forever').click();
    await visible('Episode deleted.');
    assert.equal(await button('Delete episode First episode').count(), 0);
    await button('Delete show').click();
    await button('Delete forever').click();
    await page.waitForURL(`${studio}/`);
    await visible('No podcasts yet');
    assert.deepEqual(deletions, ['episode', 'show']);
    console.log(
      'PASS Studio ownership, direct links, RSS, cancellation, refused and confirmed deletions',
    );
  } catch (error) {
    console.warn((await page.locator('body').innerText()).slice(0, 300), failures);
    throw error;
  } finally {
    await context.close();
  }
  assert.deepEqual(failures, []);
}
