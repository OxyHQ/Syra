/**
 * The life of a radio room: one Live Room per station that is switched on, kept on
 * the air by the server itself.
 *
 * A rebroadcast needs no person. The station row (profile, stream, label, licence,
 * category, language, `enabled`) is enough: {@link reconcileRadioStations} makes the
 * room exist, at boot and every minute, with nobody signed in as the profile and
 * nobody clicking "start". An admin's disable (`admin_disabled_at`) is the override.
 *
 * How the audio reaches a listener depends on the stream (`radioPlaybackMode`):
 *
 *  - `direct` (an `https:` stream): the room only lists the station and carries its
 *    URL; the listener's app plays it from the station. No proxy, recording,
 *    re-encoding or caching, and no sign-in. The reconciler checks that the stream
 *    still answers as audio and takes the room off the list after
 *    {@link RADIO_OFFLINE_AFTER} failed checks in a row; it returns with the stream.
 *  - `relay`: as `direct`, for a stream a browser cannot play itself; Syra's HTTPS
 *    stream endpoint passes it through unchanged (`routes/radioStations.routes.ts`).
 *  - `ingress` (an `http:`-only stream a browser could not play inline): LiveKit's
 *    URL ingress pulls it into the room, as a host's "add a stream" does. LiveKit
 *    cannot take a stream that announces ICY metadata (`icy-metaint`): it ends it
 *    with "unsupported mime type (application/x-icy)". The ingress is restarted only
 *    when LiveKit reports it is no longer taking audio in, with a backoff.
 *
 * Both backoffs live in the station row, so they survive deploys and are shared by
 * every API instance ({@link claimRadioStationRestart}).
 */

import type { RadioStationRow } from '../../db/rooms/radio';
import {
  radioPlaybackMode,
  claimRadioStationRestart,
  findLiveRoomIdsForStation,
  findRadioStationById,
  listEnabledRadioStations,
  markRadioStationHealthy,
  updateRadioStation,
} from '../../db/rooms/radio';
import {
  createRoom,
  findRoomById,
  stopRoomStreamFields,
  updateRoom,
  type RoomWithCredentials,
} from '../../db/rooms/rooms';
import {
  BroadcastKind,
  OwnerType,
  RoomStatus,
  RoomType,
  SpeakerPermission,
} from '../../db/rooms/types';
import {
  applyUrlIngressToRoom,
  closeLiveSession,
  validatePlayableAudioUrl,
} from '../../routes/rooms.routes';
import { describeErrorSafely } from '../../utils/error';
import { deleteIngress, isIngressRunning } from '../../utils/livekit';
import { logger } from '../../utils/logger';
import { emitLiveRoomsUpdated } from '../../utils/socket';

/** How often the stations are looked at, and how long after boot the first look is. */
export const RADIO_RECONCILE_INTERVAL_MS = 60_000;
export const RADIO_RECONCILE_INITIAL_DELAY_MS = 15_000;

/** A station that answers is not asked again for this long. */
export const RADIO_PROBE_INTERVAL_MS = 5 * 60_000;

/** Failed checks in a row that take a station's room off the list. */
export const RADIO_OFFLINE_AFTER = 3;

const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 15 * 60_000;

/**
 * How long after the n-th failed check in a row the next one may begin: 30 s, 1
 * min, 2 min ... up to 15 min. A station that answers starts over. It keeps a
 * dead station from being asked every minute forever.
 */
export function radioBackoffMs(failureCount: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(failureCount - 1, 0), BACKOFF_MAX_MS);
}

export type StartRadioOutcome =
  { ok: true; roomId: string } | { ok: false; status: 400 | 502; message: string };

/** Why a station may not be switched on, or `null` when it may. */
export function radioEnableBlocker(
  station: Pick<RadioStationRow, 'termsCheckedAt' | 'adminDisabledAt'>,
): 'terms_not_checked' | 'admin_disabled' | null {
  if (station.adminDisabledAt) return 'admin_disabled';
  if (!station.termsCheckedAt) return 'terms_not_checked';
  return null;
}

/** End every live room of a station: listeners told, listings signalled. */
export async function stopRadioRooms(stationId: string): Promise<void> {
  for (const roomId of await findLiveRoomIdsForStation(stationId)) {
    const room = await findRoomById(roomId);
    if (!room) continue;
    await closeLiveSession(room, { status: RoomStatus.ENDED, endedAt: new Date() }, 'room_ended');
  }
}

/**
 * A room hosted before radio played directly carried a LiveKit ingress: delete it
 * and clear the stream fields, so the room is only the station's listing.
 */
async function dropLegacyIngress(room: RoomWithCredentials): Promise<void> {
  if (!room.activeIngressId) return;
  try {
    await deleteIngress(room.activeIngressId);
  } catch (error) {
    logger.warn('Could not delete a legacy radio ingress', {
      roomId: room.id,
      error: describeErrorSafely(error),
    });
  }
  await stopRoomStreamFields(room.id);
}

/**
 * Make sure the station has its live room, after checking that its stream answers
 * as audio (the same SSRF-guarded probe a host's "add a stream" uses). Only the
 * station's row and a listing are written; nothing is played from here.
 */
export async function startRadioRoom(station: RadioStationRow): Promise<StartRadioOutcome> {
  const validation = await validatePlayableAudioUrl(station.streamUrl, 'stream');
  if (!validation.ok) {
    await updateRadioStation(station.id, { lastErrorAt: new Date() });
    return {
      ok: false,
      status: validation.status,
      message:
        validation.status === 502
          ? 'The station stream is temporarily unreachable'
          : 'The station stream is not playable audio',
    };
  }

  const [existingId] = await findLiveRoomIdsForStation(station.id);
  let room: RoomWithCredentials | undefined = existingId
    ? await findRoomById(existingId)
    : undefined;
  const opened = room === undefined;
  if (!room) {
    room = await createRoom({
      title: station.stationName,
      host: station.profileOxyUserId,
      type: RoomType.BROADCAST,
      ownerType: OwnerType.PROFILE,
      broadcastKind: BroadcastKind.USER,
      status: RoomStatus.LIVE,
      participants: [],
      speakers: [station.profileOxyUserId],
      maxParticipants: radioPlaybackMode(station) === 'ingress' ? 500 : 10000,
      tags: [],
      speakerPermission: SpeakerPermission.INVITED,
      recordingEnabled: false,
      category: station.category,
      language: station.language,
      radioStationId: station.id,
    });
  }

  if (radioPlaybackMode(station) !== 'ingress') {
    await dropLegacyIngress(room);
  } else {
    const outcome = await applyUrlIngressToRoom(
      room,
      room.id,
      { url: station.streamUrl, title: station.stationName },
      [],
    );
    if (!outcome.ok) {
      logger.warn('Radio stream could not be started', {
        stationId: station.id,
        error: describeErrorSafely(outcome.error),
      });
      await closeLiveSession(room, { status: RoomStatus.ENDED, endedAt: new Date() }, 'room_ended');
      await updateRadioStation(station.id, { lastErrorAt: new Date() });
      return { ok: false, status: 502, message: 'The station stream could not be started' };
    }
  }

  if (opened) emitLiveRoomsUpdated('created');
  return { ok: true, roomId: room.id };
}

/**
 * A station's data changed: what the room shows (its title, category, language) is
 * updated in place, so the room keeps its id (its listen URL, its live badge on the
 * profile). An `ingress` station whose stream changed gets the new ingress on the
 * same room.
 */
export async function syncRadioRoom(station: RadioStationRow): Promise<void> {
  for (const roomId of await findLiveRoomIdsForStation(station.id)) {
    await updateRoom(roomId, {
      title: station.stationName,
      category: station.category,
      language: station.language,
    });
  }
}

export type ReconcileResult =
  | 'off' // not meant to be on air; any live room was ended
  | 'healthy' // the room is live and the stream answers
  | 'started' // the room was opened now
  | 'failed' // the stream did not answer; the backoff runs
  | 'waiting'; // the backoff has not run out, or another instance holds the check

/** When each station was last seen answering, per process: a healthy one is not asked every minute. */
const lastSeenAnswering = new Map<string, number>();

/** For tests: forget what this process has seen. */
export function resetRadioReconcilerMemory(): void {
  lastSeenAnswering.clear();
}

/**
 * Bring one station to the state its row asks for, and say what it did. Safe to
 * call at any time and from any instance.
 */
export async function reconcileRadioStation(
  station: RadioStationRow,
  now: Date = new Date(),
): Promise<ReconcileResult> {
  if (!station.enabled || station.adminDisabledAt) {
    lastSeenAnswering.delete(station.id);
    if ((await findLiveRoomIdsForStation(station.id)).length > 0) {
      await stopRadioRooms(station.id);
    }
    return 'off';
  }

  const [liveRoomId] = await findLiveRoomIdsForStation(station.id);
  const room = liveRoomId ? await findRoomById(liveRoomId) : undefined;

  if (radioPlaybackMode(station) === 'ingress') {
    return reconcileIngressStation(station, room, now);
  }
  if (room?.activeIngressId) await dropLegacyIngress(room);

  const seen = lastSeenAnswering.get(station.id);
  if (room && seen !== undefined && now.getTime() - seen < RADIO_PROBE_INTERVAL_MS) {
    return 'healthy';
  }
  if (station.retryAt && station.retryAt.getTime() > now.getTime()) return 'waiting';

  const outcome = await startRadioRoom(station);
  if (outcome.ok) {
    lastSeenAnswering.set(station.id, now.getTime());
    await markRadioStationHealthy(station.id);
    return room ? 'healthy' : 'started';
  }

  lastSeenAnswering.delete(station.id);
  const claimed = await claimRadioStationRestart(station.id, radioBackoffMs, now);
  if (!claimed) return 'waiting';
  logger.warn('Radio stream did not answer', {
    stationId: station.id,
    failureCount: claimed.failureCount,
    nextCheckInMs: radioBackoffMs(claimed.failureCount),
    reason: outcome.message,
  });
  if (claimed.failureCount >= RADIO_OFFLINE_AFTER) await stopRadioRooms(station.id);
  return 'failed';
}

/**
 * An `ingress` station: leave it alone while LiveKit reports the ingress taking
 * audio in; otherwise (no room, no ingress, or one that ended) restart it on its
 * claim, with a backoff that grows while it keeps failing. A LiveKit outage is not
 * read as a dead stream.
 */
async function reconcileIngressStation(
  station: RadioStationRow,
  room: RoomWithCredentials | undefined,
  now: Date,
): Promise<ReconcileResult> {
  if (room?.activeIngressId) {
    try {
      if (await isIngressRunning(room.activeIngressId)) {
        await markRadioStationHealthy(station.id);
        return 'healthy';
      }
    } catch (error) {
      logger.warn('Could not ask LiveKit about a radio ingress', {
        stationId: station.id,
        error: describeErrorSafely(error),
      });
      return 'healthy';
    }
  }

  const claimed = await claimRadioStationRestart(station.id, radioBackoffMs, now);
  if (!claimed) return 'waiting';
  const outcome = await startRadioRoom(claimed);
  if (!outcome.ok) {
    logger.warn('Radio station restart failed', {
      stationId: station.id,
      failureCount: claimed.failureCount,
      nextAttemptInMs: radioBackoffMs(claimed.failureCount),
      reason: outcome.message,
    });
    return 'failed';
  }
  logger.info('Radio station on air', { stationId: station.id, roomId: outcome.roomId });
  return 'started';
}

/** One pass over every station that should be on air. A station's trouble never stops the others. */
export async function reconcileRadioStations(
  now: Date = new Date(),
): Promise<Record<ReconcileResult, number>> {
  const counts: Record<ReconcileResult, number> = {
    off: 0,
    healthy: 0,
    started: 0,
    failed: 0,
    waiting: 0,
  };
  for (const station of await listEnabledRadioStations()) {
    try {
      counts[await reconcileRadioStation(station, now)] += 1;
    } catch (error) {
      counts.failed += 1;
      logger.error('Radio reconcile failed for a station', {
        stationId: station.id,
        error: describeErrorSafely(error),
      });
    }
  }
  return counts;
}

let timer: ReturnType<typeof setInterval> | null = null;
let starting: ReturnType<typeof setTimeout> | null = null;
let running = false;

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const counts = await reconcileRadioStations();
    if (counts.started + counts.failed > 0) logger.info('Radio reconcile', counts);
  } catch (error) {
    logger.error('Radio reconcile pass failed', { error: describeErrorSafely(error) });
  } finally {
    running = false;
  }
}

/** Start the reconciler: a first pass shortly after boot, then every minute. */
export function startRadioReconciler(): void {
  if (timer || starting) return;
  starting = setTimeout(() => {
    starting = null;
    void tick();
    timer = setInterval(() => void tick(), RADIO_RECONCILE_INTERVAL_MS);
    timer.unref?.();
  }, RADIO_RECONCILE_INITIAL_DELAY_MS);
  starting.unref?.();
  logger.info('Radio reconciler started', { intervalMs: RADIO_RECONCILE_INTERVAL_MS });
}

export function stopRadioReconciler(): void {
  if (starting) clearTimeout(starting);
  if (timer) clearInterval(timer);
  starting = null;
  timer = null;
}

/**
 * LiveKit ended a radio room's ingress (an `ingress` station's stream dropped). Returns whether the room belonged to a station, so the caller
 * knows the podcast queue logic must not run on it.
 */
export async function handleRadioIngressEnded(room: RoomWithCredentials): Promise<boolean> {
  if (!room.radioStationId) return false;
  const station = await findRadioStationById(room.radioStationId);
  if (!station) {
    await closeLiveSession(room, { status: RoomStatus.ENDED, endedAt: new Date() }, 'room_ended');
    return true;
  }
  await reconcileRadioStation(station);
  return true;
}
