/**
 * The life of a radio room: one Live Room per enabled station, playing the
 * station's own stream.
 *
 * It does not add an audio path. The stream goes through the same LiveKit URL
 * ingress a host's "add a stream" uses (`applyUrlIngressToRoom`, after the same
 * SSRF-guarded `validatePlayableAudioUrl` probe): LiveKit pulls the station's URL
 * and listeners hear it from LiveKit, never from the station. The room is hosted
 * as the profile the station is attached to, is a `broadcast` (nobody but the
 * host may speak), and is never recorded — a third party's programme is not ours
 * to keep.
 *
 * The station is the source of truth, the room its shadow: disabling or removing
 * a station ends its rooms in the same call, and a stream that drops is restarted
 * once and then given up on (see {@link handleRadioIngressEnded}), so a dead
 * station never stays listed as live.
 */

import type { RadioStationRow } from '../../db/rooms/radio';
import {
  findLiveRoomIdsForStation,
  findRadioStationById,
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
import { logger } from '../../utils/logger';
import { emitLiveRoomsUpdated } from '../../utils/socket';

/** A radio room is a listening room, not a stage; the cap keeps LiveKit cost bounded. */
export const RADIO_ROOM_MAX_PARTICIPANTS = 500;

/**
 * A stream that drops twice within this window is not restarted a second time:
 * the room ends instead. It bounds the loop "ingress ends → restart → ingress
 * ends" a station that accepts a connection and then closes it would otherwise
 * run forever.
 */
export const RADIO_RESTART_WINDOW_MS = 2 * 60_000;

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
  const validation = await validatePlayableAudioUrl(station.streamUrl);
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
    const created = await createRoom({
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
    room = created;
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

/**
 * LiveKit ended the room's ingress (the station dropped, or its server closed).
 * Returns whether the room belonged to a station, so the caller knows the podcast
 * queue logic must not run on it.
 *
 * The first drop restarts the stream once; a second within
 * {@link RADIO_RESTART_WINDOW_MS}, a station that was switched off meanwhile, or
 * a restart that fails ends the room. The station stays enabled: the owner or an
 * admin puts it back on air with one call, and nothing listed as live is silent.
 */
export async function handleRadioIngressEnded(room: RoomWithCredentials): Promise<boolean> {
  if (!room.radioStationId) return false;

  const station = await findRadioStationById(room.radioStationId);
  if (!station) {
    await closeLiveSession(room, { status: RoomStatus.ENDED, endedAt: new Date() }, 'room_ended');
    return true;
  }

  const now = Date.now();
  const droppedRecently =
    station.lastErrorAt !== null && now - station.lastErrorAt.getTime() < RADIO_RESTART_WINDOW_MS;
  await updateRadioStation(station.id, { lastErrorAt: new Date(now) });

  if (!station.enabled || droppedRecently) {
    await stopRadioRooms(station.id);
    return true;
  }
  await startRadioRoom(station);
  return true;
}
