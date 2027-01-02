/**
 * A station is data, and the server keeps it on air: the reconciler that starts a
 * room for every enabled station at boot, restarts one whose stream dropped with a
 * backoff that survives restarts, and puts one out the moment an admin disables it;
 * and the operator command that writes the data. LiveKit and the station's server
 * are faked (`test/radioFakes.ts`).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { radioFakes } from '../../test/radioFakes';
import { clearDb, connectDb, disconnectDb } from '../../test/postgres';
import {
  findLiveRoomIdsForStation,
  findRadioStationById,
  insertRadioStation,
  toPublicRadio,
  updateRadioStation,
  type RadioStationRow,
} from '../../db/rooms/radio';
import { findRoomById, updateRoom } from '../../db/rooms/rooms';
import { listenUrl, loadSpecs, parseArgs, run } from '../../scripts/attachRadioStation';
import { applyAttach, parseStationSpec, planAttach } from './attachRadioStation';
import {
  RADIO_RECONCILE_INTERVAL_MS,
  radioBackoffMs,
  radioEnableBlocker,
  reconcileRadioStation,
  reconcileRadioStations,
  resetRadioReconcilerMemory,
} from './radioRooms';

beforeAll(async () => {
  radioFakes.on();
  await connectDb();
});
afterEach(async () => {
  radioFakes.reset();
  resetRadioReconcilerMemory();
  await clearDb();
});
afterAll(async () => {
  radioFakes.off();
  await disconnectDb();
});

const STREAM = 'https://stream.example.org/live.mp3';
/** An `http:`-only stream: a browser could not play it inline, so LiveKit pulls it. */
const HTTP_STREAM = 'http://stream.example.org/live.mp3';

async function station(
  fields: Partial<Parameters<typeof insertRadioStation>[0]> & { enabled?: boolean } = {},
): Promise<RadioStationRow> {
  const { enabled, ...rest } = fields;
  const created = await insertRadioStation({
    profileOxyUserId: 'profile-1',
    stationName: 'Radio Ejemplo',
    officialSiteUrl: 'https://radio.example.org',
    streamUrl: STREAM,
    category: 'music',
    language: 'es',
    termsCheckedAt: new Date(),
    createdByOxyUserId: 'operator',
    ...rest,
  });
  if (!created) throw new Error('station not created');
  if (!enabled) return created;
  return (await updateRadioStation(created.id, { enabled: true })) ?? created;
}

const refresh = async (id: string) => {
  const found = await findRadioStationById(id);
  if (!found) throw new Error('station gone');
  return found;
};

describe('the backoff', () => {
  it('doubles from 30 s up to 15 min', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 10].map(radioBackoffMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000, 900_000,
    ]);
    expect(RADIO_RECONCILE_INTERVAL_MS).toBe(60_000);
  });

  it('will not switch a station on without its terms, or against an admin', () => {
    const now = new Date();
    expect(radioEnableBlocker({ termsCheckedAt: null, adminDisabledAt: null })).toBe(
      'terms_not_checked',
    );
    expect(radioEnableBlocker({ termsCheckedAt: now, adminDisabledAt: now })).toBe(
      'admin_disabled',
    );
    expect(radioEnableBlocker({ termsCheckedAt: now, adminDisabledAt: null })).toBeNull();
  });
});

describe('the reconciler', () => {
  it('opens the room of an enabled station at boot with nobody signed in, and plays nothing', async () => {
    const enabled = await station({ enabled: true });
    expect(await findLiveRoomIdsForStation(enabled.id)).toEqual([]);

    expect(await reconcileRadioStations()).toMatchObject({ started: 1, failed: 0 });

    const [roomId] = await findLiveRoomIdsForStation(enabled.id);
    const room = roomId ? await findRoomById(roomId) : undefined;
    expect(room).toMatchObject({
      host: 'profile-1',
      title: 'Radio Ejemplo',
      type: 'broadcast',
      status: 'live',
      recordingEnabled: false,
      radioStationId: enabled.id,
      activeIngressId: null,
      activeStreamUrl: null,
    });
    // The listener plays the station's own stream: nothing is pulled through LiveKit.
    expect(radioFakes.ingressRequests).toEqual([]);
  });

  it('asks a healthy station only every few minutes, and never opens a second room', async () => {
    const enabled = await station({ enabled: true });
    const t0 = new Date('2027-01-02T10:00:00Z');
    expect(await reconcileRadioStation(enabled, t0)).toBe('started');
    expect(await reconcileRadioStation(enabled, new Date(t0.getTime() + 60_000))).toBe('healthy');
    expect(await reconcileRadioStation(enabled, new Date(t0.getTime() + 6 * 60_000))).toBe(
      'healthy',
    );
    expect(await findLiveRoomIdsForStation(enabled.id)).toHaveLength(1);
  });

  it('skips a station that is off, has no terms, or was disabled by an admin', async () => {
    await station({ profileOxyUserId: 'p-off' });
    await station({ profileOxyUserId: 'p-admin', enabled: true }).then((s) =>
      updateRadioStation(s.id, { enabled: false, adminDisabledAt: new Date() }),
    );
    expect(await reconcileRadioStations()).toEqual({
      off: 0,
      healthy: 0,
      started: 0,
      failed: 0,
      waiting: 0,
    });
  });

  it('takes a legacy LiveKit ingress off a room that now plays directly, and keeps the room', async () => {
    const enabled = await station({ enabled: true });
    await reconcileRadioStation(enabled);
    const [roomId] = await findLiveRoomIdsForStation(enabled.id);
    await updateRoom(roomId ?? '', { activeIngressId: 'IN_legacy', activeStreamUrl: STREAM });

    expect(await reconcileRadioStation(await refresh(enabled.id))).toBe('healthy');
    expect(radioFakes.deletedIngresses).toEqual(['IN_legacy']);
    const room = roomId ? await findRoomById(roomId) : undefined;
    expect(room).toMatchObject({ activeIngressId: null, activeStreamUrl: null, status: 'live' });
    expect(await findLiveRoomIdsForStation(enabled.id)).toEqual([roomId ?? '']);
  });

  it('takes the room off the list after three failed checks, with a growing wait, and brings it back', async () => {
    const enabled = await station({ enabled: true });
    const t0 = new Date('2027-01-02T10:00:00Z');
    await reconcileRadioStation(enabled, t0);
    resetRadioReconcilerMemory();
    radioFakes.upstream = { statusCode: 503, contentType: 'audio/mpeg' };

    const at = (ms: number) => new Date(t0.getTime() + ms);
    expect(await reconcileRadioStation(await refresh(enabled.id), at(10 * 60_000))).toBe('failed');
    expect(await findLiveRoomIdsForStation(enabled.id)).toHaveLength(1);
    // The backoff holds the next check back.
    expect(await reconcileRadioStation(await refresh(enabled.id), at(10 * 60_000 + 5_000))).toBe(
      'waiting',
    );
    expect((await refresh(enabled.id)).failureCount).toBe(1);

    expect(await reconcileRadioStation(await refresh(enabled.id), at(12 * 60_000))).toBe('failed');
    expect(await findLiveRoomIdsForStation(enabled.id)).toHaveLength(1);
    expect(await reconcileRadioStation(await refresh(enabled.id), at(20 * 60_000))).toBe('failed');
    const down = await refresh(enabled.id);
    expect(down.failureCount).toBe(3);
    expect(down.lastErrorAt).not.toBeNull();
    expect(await findLiveRoomIdsForStation(enabled.id)).toEqual([]);

    // The station answers again: the next permitted check lists it and the wait starts over.
    radioFakes.upstream = { statusCode: 200, contentType: 'audio/mpeg' };
    const later = new Date((down.retryAt?.getTime() ?? 0) + 1);
    expect(await reconcileRadioStation(down, later)).toBe('started');
    expect(await findLiveRoomIdsForStation(enabled.id)).toHaveLength(1);
    expect(await refresh(enabled.id)).toMatchObject({ failureCount: 0, retryAt: null });
  });

  it("ends the room the moment an admin's disable is seen", async () => {
    const enabled = await station({ enabled: true });
    await reconcileRadioStation(enabled);
    const disabled = await updateRadioStation(enabled.id, {
      enabled: false,
      adminDisabledAt: new Date(),
    });
    expect(await reconcileRadioStation(disabled ?? enabled)).toBe('off');
    expect(await findLiveRoomIdsForStation(enabled.id)).toEqual([]);
  });
});

describe('an http-only station, pulled in by LiveKit', () => {
  it('starts one ingress, leaves a playing stream alone, restarts one that dropped and backs off', async () => {
    const enabled = await station({ enabled: true, streamUrl: HTTP_STREAM });
    const t0 = new Date('2027-01-02T10:00:00Z');
    expect(await reconcileRadioStation(enabled, t0)).toBe('started');
    expect(radioFakes.ingressRequests).toHaveLength(1);
    const [roomId] = await findLiveRoomIdsForStation(enabled.id);

    // Playing: only looked at, however often.
    expect(
      await reconcileRadioStation(await refresh(enabled.id), new Date(t0.getTime() + 60_000)),
    ).toBe('healthy');
    expect(radioFakes.ingressRequests).toHaveLength(1);

    // It dropped on LiveKit's side: the same room gets a new ingress.
    radioFakes.dropAll();
    expect(
      await reconcileRadioStation(await refresh(enabled.id), new Date(t0.getTime() + 120_000)),
    ).toBe('started');
    expect(radioFakes.ingressRequests).toHaveLength(2);
    expect(await findLiveRoomIdsForStation(enabled.id)).toEqual([roomId ?? '']);

    // Dropped again at once: the backoff holds the restart back.
    radioFakes.dropAll();
    expect(
      await reconcileRadioStation(await refresh(enabled.id), new Date(t0.getTime() + 121_000)),
    ).toBe('waiting');
    expect(radioFakes.ingressRequests).toHaveLength(2);
    const later = await refresh(enabled.id);
    expect(later.failureCount).toBeGreaterThanOrEqual(1);
    expect(await reconcileRadioStation(later, new Date((later.retryAt?.getTime() ?? 0) + 1))).toBe(
      'started',
    );
    expect(radioFakes.ingressRequests).toHaveLength(3);
  });

  it('starts the backoff over once it is seen playing, and lets only one instance restart it', async () => {
    const enabled = await station({ enabled: true, streamUrl: HTTP_STREAM });
    const outcomes = await Promise.all([
      reconcileRadioStation(enabled),
      reconcileRadioStation(enabled),
      reconcileRadioStation(enabled),
    ]);
    expect(outcomes.filter((outcome) => outcome === 'started')).toHaveLength(1);
    expect(radioFakes.ingressRequests).toHaveLength(1);
    expect(await reconcileRadioStation(await refresh(enabled.id))).toBe('healthy');
    expect(await refresh(enabled.id)).toMatchObject({ failureCount: 0, retryAt: null });
  });

  it('does not read a LiveKit outage as a dead stream', async () => {
    const enabled = await station({ enabled: true, streamUrl: HTTP_STREAM });
    await reconcileRadioStation(enabled);
    radioFakes.livekitDown = true;
    expect(await reconcileRadioStation(await refresh(enabled.id))).toBe('healthy');
    expect(radioFakes.ingressRequests).toHaveLength(1);
  });

  it('lists no dead room when the stream will not start, and retries with a growing wait', async () => {
    const enabled = await station({ enabled: true, streamUrl: HTTP_STREAM });
    radioFakes.upstream = { statusCode: 503, contentType: 'audio/mpeg' };
    const t0 = new Date('2027-01-02T10:00:00Z');
    expect(await reconcileRadioStation(enabled, t0)).toBe('failed');
    expect(await findLiveRoomIdsForStation(enabled.id)).toEqual([]);
    expect(
      await reconcileRadioStation(await refresh(enabled.id), new Date(t0.getTime() + 5_000)),
    ).toBe('waiting');
    radioFakes.upstream = { statusCode: 200, contentType: 'audio/mpeg' };
    const first = await refresh(enabled.id);
    expect(await reconcileRadioStation(first, new Date((first.retryAt?.getTime() ?? 0) + 1))).toBe(
      'started',
    );
    expect(await findLiveRoomIdsForStation(enabled.id)).toHaveLength(1);
  });

  it('is not exposed as a stream URL, and an https station is', () => {
    const https = toPublicRadio({
      ...({} as RadioStationRow),
      id: 'a',
      stationName: 'A',
      officialSiteUrl: 'https://a.example',
      streamUrl: STREAM,
      licenceName: null,
      licenceUrl: null,
    });
    expect(https).toMatchObject({ playback: 'direct', streamUrl: STREAM });
    const http = toPublicRadio({
      ...({} as RadioStationRow),
      id: 'b',
      stationName: 'B',
      officialSiteUrl: 'https://b.example',
      streamUrl: HTTP_STREAM,
      licenceName: null,
      licenceUrl: null,
    });
    expect(http).toMatchObject({ playback: 'ingress' });
    expect(http).not.toHaveProperty('streamUrl');
  });
});

describe('a relayed station', () => {
  it('plays like a direct one: a room with no ingress, listed with the relay URL', async () => {
    const relayed = await station({ enabled: true, streamUrl: HTTP_STREAM, playback: 'relay' });
    expect(await reconcileRadioStation(relayed)).toBe('started');
    expect(radioFakes.ingressRequests).toEqual([]);
    const pub = toPublicRadio(relayed);
    expect(pub.playback).toBe('direct');
    expect(pub.streamUrl).toBe(`https://api.syra.fm/api/radio-stations/${relayed.id}/stream`);
    expect(JSON.stringify(pub)).not.toContain('stream.example.org');
  });
});

describe('the station data', () => {
  const profile = { id: 'profile-1', language: 'en' };
  const deps = {
    resolveProfile: async (handle: string) =>
      handle === 'missing@example.social' ? undefined : profile,
  };
  const spec = (over: Record<string, unknown> = {}) => {
    const parsed = parseStationSpec(
      {
        profile: '@gothamist.com@bsky.social',
        stationName: 'WNYC FM',
        officialSiteUrl: 'https://www.wnyc.org/',
        streamUrl: STREAM,
        category: 'news',
        termsChecked: true,
        ...over,
      },
      'test',
    );
    if (!parsed.ok) throw new Error(parsed.message);
    return parsed.value;
  };

  it('is checked: URLs must be http(s), a licence needs both halves, a category must exist', () => {
    const bad = (over: Record<string, unknown>) => parseStationSpec({ ...spec(), ...over }, 'x').ok;
    expect(bad({ streamUrl: 'ftp://x.example/a' })).toBe(false);
    expect(bad({ officialSiteUrl: 'javascript:alert(1)' })).toBe(false);
    expect(bad({ licenceName: 'CC BY-NC-SA 4.0' })).toBe(false);
    expect(bad({ licenceName: 'CC BY-NC-SA 4.0', licenceUrl: 'https://cc.example/' })).toBe(true);
    expect(bad({ category: 'gossip' })).toBe(false);
    expect(bad({ profile: '' })).toBe(false);
    expect(spec().profile).toBe('gothamist.com@bsky.social');
  });

  it('creates, switches on and starts a station, and a second run changes nothing', async () => {
    const plan = await planAttach(spec(), {}, deps);
    expect(plan).toMatchObject({ action: 'create', blocked: undefined });
    expect(plan.desired).toMatchObject({ category: 'news', language: 'en' });

    const result = await applyAttach(plan, { operator: 'operator-1' });
    expect(result.reconcile).toBe('started');
    expect(result.roomId).toBeDefined();
    const created = await refresh(result.stationId);
    expect(created).toMatchObject({
      enabled: true,
      stationName: 'WNYC FM',
      language: 'en',
      createdByOxyUserId: 'operator-1',
    });
    expect(created.termsCheckedAt).not.toBeNull();

    const again = await planAttach(spec(), {}, deps);
    expect(again).toMatchObject({ action: 'unchanged', changes: [] });
    const second = await applyAttach(again, { operator: 'operator-1' });
    expect(second.reconcile).toBe('healthy');
    expect(second.roomId).toBe(result.roomId);
    expect(radioFakes.ingressRequests).toEqual([]);
  });

  it('updates a station whose data changed and keeps its room, listen URL and id', async () => {
    const first = await applyAttach(await planAttach(spec(), {}, deps), { operator: 'o' });
    const next = spec({
      stationName: 'WNYC 93.9 FM',
      streamUrl: 'https://stream2.example.org/live.mp3',
      category: 'talk',
      licenceName: 'CC BY-NC-SA 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    });
    const plan = await planAttach(next, {}, deps);
    expect(plan.action).toBe('update');
    expect(plan.changes).toEqual([
      'stationName',
      'streamUrl',
      'category',
      'licenceName',
      'licenceUrl',
    ]);

    const result = await applyAttach(plan, { operator: 'o' });
    expect(result.roomId).toBe(first.roomId);
    const room = result.roomId ? await findRoomById(result.roomId) : undefined;
    expect(room).toMatchObject({ title: 'WNYC 93.9 FM', category: 'talk', status: 'live' });
    expect(await findLiveRoomIdsForStation(first.stationId)).toEqual([result.roomId ?? '']);
    expect(radioFakes.ingressRequests).toEqual([]);
  });

  it('moves an http-only station to its new stream on the same room', async () => {
    const http = spec({ streamUrl: HTTP_STREAM });
    const first = await applyAttach(await planAttach(http, {}, deps), { operator: 'o' });
    expect(radioFakes.ingressRequests).toHaveLength(1);
    const moved = spec({ streamUrl: 'http://stream2.example.org/live.mp3' });
    const result = await applyAttach(await planAttach(moved, {}, deps), { operator: 'o' });
    expect(result.roomId).toBe(first.roomId);
    expect(radioFakes.ingressRequests.map((r) => r.url)).toEqual([
      HTTP_STREAM,
      'http://stream2.example.org/live.mp3',
    ]);
  });

  it('refuses to switch on without the terms confirmed, or against an admin disable', async () => {
    const noTerms = await planAttach(spec({ termsChecked: false }), {}, deps);
    expect(noTerms.blocked).toMatch(/termsChecked/);
    await expect(applyAttach(noTerms, { operator: 'o' })).rejects.toThrow(/termsChecked/);

    const first = await applyAttach(await planAttach(spec(), {}, deps), { operator: 'o' });
    await updateRadioStation(first.stationId, { enabled: false, adminDisabledAt: new Date() });
    const blocked = await planAttach(spec(), {}, deps);
    expect(blocked.blocked).toMatch(/admin disabled/);

    const override = await planAttach(spec(), { clearAdminDisable: true }, deps);
    expect(override.blocked).toBeUndefined();
    const result = await applyAttach(override, { operator: 'o', clearAdminDisable: true });
    expect(result.roomId).toBeDefined();
    expect((await refresh(first.stationId)).adminDisabledAt).toBeNull();
  });

  it('fails on a profile that does not exist', async () => {
    await expect(planAttach(spec({ profile: 'missing@example.social' }), {}, deps)).rejects.toThrow(
      /profile not found/,
    );
  });
});

describe('the operator command', () => {
  const deps = { resolveProfile: async () => ({ id: 'profile-1', language: 'es' }) };
  const single = (over: Record<string, string | boolean> = {}) =>
    parseArgs([
      '--profile=wnyc@bsky.social',
      '--name=WNYC FM',
      '--site=https://www.wnyc.org/',
      `--stream=${STREAM}`,
      '--terms-checked',
      ...Object.entries(over).map(([k, v]) => (v === true ? `--${k}` : `--${k}=${v}`)),
    ]);

  it('previews by default and writes nothing, even with --apply next to --dry-run', async () => {
    const lines: string[] = [];
    expect((await run(single(), (l) => lines.push(l), deps)).failed).toBe(0);
    expect(lines[0]).toMatch(/PREVIEW/);
    expect(lines.join('\n')).toContain('CREATE');
    expect(radioFakes.ingressRequests).toEqual([]);

    const dry = parseArgs([
      ...['--dry-run', '--apply', '--operator=o'],
      ...process.argv.slice(0, 0),
    ]);
    expect(dry.apply && dry.dryRun).toBe(true);
    await run({ ...single(), apply: true, dryRun: true, operator: 'o' }, () => {}, deps);
    expect(radioFakes.ingressRequests).toEqual([]);
  });

  it('applies with an operator, prints the room and its Mention listen URL, and is idempotent', async () => {
    await expect(run({ ...single(), apply: true }, () => {}, deps)).rejects.toThrow(/--operator/);

    const lines: string[] = [];
    const first = await run(
      { ...single(), apply: true, operator: 'o' },
      (l) => lines.push(l),
      deps,
    );
    expect(first).toEqual({ failed: 0, total: 1 });
    const listen = lines.find((line) => line.includes('listen='));
    expect(listen).toMatch(/room=\S+ listen=https:\/\/mention\.org\/live-rooms\//);

    const again: string[] = [];
    await run({ ...single(), apply: true, operator: 'o' }, (l) => again.push(l), deps);
    expect(again.join('\n')).toContain('UNCHANGED');
    expect(radioFakes.ingressRequests).toEqual([]);
    expect(listenUrl('abc')).toBe('https://mention.org/live-rooms/abc');
  });

  it('reports a station whose stream does not play and applies nothing for it', async () => {
    radioFakes.upstream = { statusCode: 404, contentType: 'text/html' };
    const lines: string[] = [];
    const result = await run(
      { ...single(), apply: true, operator: 'o' },
      (l) => lines.push(l),
      deps,
    );
    expect(result.failed).toBe(1);
    expect(lines.join('\n')).toContain('stream check failed');
    expect(radioFakes.ingressRequests).toEqual([]);
  });
});

describe('where the stations come from', () => {
  const list = [
    {
      profile: 'a@example.social',
      stationName: 'A',
      officialSiteUrl: 'https://a.example/',
      streamUrl: 'https://a.example/live.mp3',
      termsChecked: true,
    },
    {
      profile: 'b@example.social',
      stationName: 'B',
      officialSiteUrl: 'https://b.example/',
      streamUrl: 'https://b.example/live.mp3',
      licenceName: 'CC BY-NC-SA 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
      termsChecked: true,
    },
  ];
  const noStdin = { readStdin: async () => '' };

  it('never from the repository: with no source named there is nothing to run', async () => {
    await expect(loadSpecs(parseArgs([]), noStdin)).rejects.toThrow(/exactly one source/);
    await expect(loadSpecs(parseArgs(['--stdin', '--json=[]']), noStdin)).rejects.toThrow(
      /exactly one source/,
    );
  });

  it('reads a list from a file, standard input or an argument, and filters with --only', async () => {
    const { writeFile, rm } = await import('node:fs/promises');
    const file = `/tmp/radio-stations-${process.pid}.json`;
    await writeFile(file, JSON.stringify(list));
    try {
      expect(await loadSpecs(parseArgs([`--file=${file}`]), noStdin)).toHaveLength(2);
    } finally {
      await rm(file, { force: true });
    }
    expect(
      await loadSpecs(parseArgs(['--stdin']), { readStdin: async () => JSON.stringify(list) }),
    ).toHaveLength(2);
    const only = await loadSpecs(
      parseArgs([`--json=${JSON.stringify(list)}`, '--only=b@']),
      noStdin,
    );
    expect(only.map((spec) => spec.stationName)).toEqual(['B']);
    expect(only[0]).toMatchObject({ licenceName: 'CC BY-NC-SA 4.0' });
  });

  it('refuses a list with one bad entry, whole, and a URL that is not https', async () => {
    const bad = JSON.stringify([list[0], { ...list[1], streamUrl: 'ftp://x.example/a' }]);
    await expect(loadSpecs(parseArgs([`--json=${bad}`]), noStdin)).rejects.toThrow(
      /entry 2 \(b@example.social\)/,
    );
    await expect(
      loadSpecs(parseArgs(['--url=http://x.example/list.json']), noStdin),
    ).rejects.toThrow(/https/);
    await expect(loadSpecs(parseArgs(['--json={"a":1}']), noStdin)).rejects.toThrow(/array/);
  });

  it('applies a whole list through the same run, one station at a time', async () => {
    const deps = { resolveProfile: async (h: string) => ({ id: `id-${h}` }) };
    const lines: string[] = [];
    const result = await run(
      { ...parseArgs([`--json=${JSON.stringify(list)}`]), apply: true, operator: 'o' },
      (line) => lines.push(line),
      deps,
    );
    expect(result).toEqual({ failed: 0, total: 2 });
    expect(radioFakes.ingressRequests).toEqual([]);
    expect(lines.filter((line) => line.includes('listen='))).toHaveLength(2);
  });
});
