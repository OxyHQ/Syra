/**
 * The life of a radio room: one Live Room per station that is switched on,
 * playing the station's own stream, kept on air by the server itself.
 *
 * A rebroadcast needs no person: the station row (profile, stream, label, licence,
 * category, language, `enabled`) is enough, and {@link reconcileRadioStations}
 * makes the room exist and keep playing, at boot and every minute. Nobody signs in
 * as the profile and nobody clicks "start"; an admin's disable
 * (`admin_disabled_at`) is the override that stops it.
 *
 * It does not add an audio path. The stream goes through the same LiveKit URL
 * ingress a host's "add a stream" uses (`applyUrlIngressToRoom`, after the same
 * SSRF-guarded `validatePlayableAudioUrl` probe): LiveKit pulls the station's URL
 * and listeners hear it from LiveKit, never from the station. The room is hosted
 * as the profile the station is attached to, is a `broadcast` (nobody but the host
 * may speak), and is never recorded — a third party's programme is not ours to keep.
 *
 * A stream that drops or a restart that fails is retried with a backoff
 * ({@link radioBackoffMs}) that lives in the station row, so it survives deploys
 * and is shared by every API instance: {@link claimRadioStationRestart} lets one
 * instance restart a station at a time.
 */

import type { RadioStationRow } from '../../db/rooms/radio';
import {
  claimRadioStationRestart,
  findLiveRoomIdsForStation,
  findRadioStationById,
  listEnabledRadioStations,
  markRadioStationHealthy,
  updateRadioStation,
} from '../../db/rooms/radio';
import { createRoom, findRoomById, type RoomWithCredentials } from '../../db/rooms/rooms';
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
import { isIngressRunning } from '../../utils/livekit';
import { logger } from '../../utils/logger';
import { emitLiveRoomsUpdated } from '../../utils/socket';

/** A radio room is a listening room, not a stage; the cap keeps LiveKit cost bounded. */
export const RADIO_ROOM_MAX_PARTICIPANTS = 500;

/** How often every station is checked, and how long after boot the first check runs. */
export const RADIO_RECONCILE_INTERVAL_MS = 60_000;
export const RADIO_RECONCILE_INITIAL_DELAY_MS = 15_000;

const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 15 * 60_000;

/**
 * How long after the n-th restart in a row the next one may begin: 30 s, 1 min,
 * 2 min ... up to 15 min. A station seen playing starts over. It is what stops a
 * station that accepts a connection and drops it from being restarted in a loop,
 * and a dead one from being probed every minute forever.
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

/** End every live room of a station: audio cut, listeners told, listings signalled. */
export async function stopRadioRooms(stationId: string): Promise<void> {
  for (const roomId of await findLiveRoomIdsForStation(stationId)) {
    const room = await findRoomById(roomId);
    if (!room) continue;
    await closeLiveSession(room, { status: RoomStatus.ENDED, endedAt: new Date() }, 'room_ended');
  }
}

/**
 * Put the station on air: probe its stream, take its live room (or open one) and
 * start the ingress on it. A failure leaves no live room behind.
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
      maxParticipants: RADIO_ROOM_MAX_PARTICIPANTS,
      tags: [],
      speakerPermission: SpeakerPermission.INVITED,
      recordingEnabled: false,
      category: station.category,
      language: station.language,
      radioStationId: station.id,
    });
  }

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

  if (opened) emitLiveRoomsUpdated('created');
  return { ok: true, roomId: room.id };
}

export type ReconcileResult =
  | 'off' // not meant to be on air; any live room was ended
  | 'healthy' // the room is live and LiveKit is taking the stream in
  | 'started' // the room was (re)started now
  | 'failed' // a restart was attempted and did not work; the backoff runs
  | 'waiting'; // another instance holds the restart, or the backoff has not run out

/**
 * Bring one station to the state its row asks for, and say what it did. Safe to
 * call at any time and from any instance: a station that is playing is only
 * looked at, and a restart needs the station's claim.
 */
export async function reconcileRadioStation(
  station: RadioStationRow,
  now: Date = new Date(),
): Promise<ReconcileResult> {
  if (!station.enabled || station.adminDisabledAt) {
    if ((await findLiveRoomIdsForStation(station.id)).length > 0) {
      await stopRadioRooms(station.id);
    }
    return 'off';
  }

  const [liveRoomId] = await findLiveRoomIdsForStation(station.id);
  const room = liveRoomId ? await findRoomById(liveRoomId) : undefined;
  if (room?.activeIngressId) {
    try {
      if (await isIngressRunning(room.activeIngressId)) {
        await markRadioStationHealthy(station.id);
        return 'healthy';
      }
    } catch (error) {
      // LiveKit could not be asked: that is not a dead stream, and restarting every
      // station because of it would only add load to a server that is struggling.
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
 * LiveKit ended the room's ingress (the station dropped, or its server closed).
 * Returns whether the room belonged to a station, so the caller knows the podcast
 * queue logic must not run on it. The restart is the reconciler's, at once instead
 * of at its next pass, with the same backoff.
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
