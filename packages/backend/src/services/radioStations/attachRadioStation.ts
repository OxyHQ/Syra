/**
 * Attach a radio station to a profile, switch it on and put it on air — the
 * operator command's engine (`scripts/attachRadioStation.ts`).
 *
 * It is a plan and then an apply, so a run can be previewed: {@link planAttach}
 * reads and checks, writes nothing, and says what would change; {@link applyAttach}
 * does it. Running the same spec twice changes nothing the second time.
 *
 * It writes the station row through the same model the admin routes use and lets
 * {@link reconcileRadioStation} do the rest — the one path that starts a radio room,
 * also at boot and every minute — so the room is hosted as the imported profile
 * without anyone signing in as it.
 */

import type { RadioPlayback, RadioStationRow } from '../../db/rooms/radio';
import {
  findLiveRoomIdsForStation,
  radioPlaybackMode,
  findRadioStationByProfile,
  insertRadioStation,
  updateRadioStation,
  type UpdateRadioStationInput,
} from '../../db/rooms/radio';
import { findLatestCategoryForHost } from '../../db/rooms/rooms';
import type { RoomCategory } from '../../db/rooms/types';
import {
  STATION_NAME_MAX,
  parseHttpUrl,
  parseLicence,
  parseOptionalCategory,
  parseOptionalLanguage,
  parseOptionalPlayback,
  parseText,
  type Parsed,
} from './radioInput';
import {
  radioEnableBlocker,
  reconcileRadioStation,
  startRadioRoom,
  syncRadioRoom,
} from './radioRooms';

/** One station as an operator writes it (a JSON object in the data file, or the flags). */
export interface StationSpec {
  /** A Mention handle (`gothamist.com@bsky.social`) or an Oxy account id. */
  profile: string;
  stationName: string;
  officialSiteUrl: string;
  streamUrl: string;
  category?: RoomCategory;
  language?: string;
  /** Leave out to let the stream URL decide (https direct, http LiveKit). */
  playback?: RadioPlayback;
  licenceName?: string;
  licenceUrl?: string;
  /** The operator's confirmation that the station's terms allow this. Needed to switch it on. */
  termsChecked: boolean;
}

export function parseStationSpec(raw: unknown, label: string): Parsed<StationSpec> {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const prefix = (message: string) => ({ ok: false as const, message: `${label}: ${message}` });
  const profile = parseText(body.profile, 'profile', 256);
  if (!profile.ok) return prefix(profile.message);
  const name = parseText(body.stationName, 'stationName', STATION_NAME_MAX);
  if (!name.ok) return prefix(name.message);
  const site = parseHttpUrl(body.officialSiteUrl, 'officialSiteUrl');
  if (!site.ok) return prefix(site.message);
  const stream = parseHttpUrl(body.streamUrl, 'streamUrl');
  if (!stream.ok) return prefix(stream.message);
  const category = parseOptionalCategory(body.category);
  if (!category.ok) return prefix(category.message);
  const language = parseOptionalLanguage(body.language);
  if (!language.ok) return prefix(language.message);
  const licence = parseLicence(body.licenceName, body.licenceUrl);
  if (!licence.ok) return prefix(licence.message);
  const playback = parseOptionalPlayback(body.playback);
  if (!playback.ok) return prefix(playback.message);
  return {
    ok: true,
    value: {
      profile: profile.value.replace(/^@/, ''),
      stationName: name.value,
      officialSiteUrl: site.value,
      streamUrl: stream.value,
      ...(category.value ? { category: category.value } : {}),
      ...(language.value ? { language: language.value } : {}),
      ...(playback.value ? { playback: playback.value } : {}),
      ...(licence.value ? { licenceName: licence.value.name, licenceUrl: licence.value.url } : {}),
      termsChecked: body.termsChecked === true,
    },
  };
}

/** What the command needs from outside: who the profile is. */
export interface AttachDeps {
  resolveProfile(profile: string): Promise<{ id: string; language?: string } | undefined>;
}

export type AttachAction = 'create' | 'update' | 'unchanged';

export interface AttachPlan {
  spec: StationSpec;
  profileOxyUserId: string;
  action: AttachAction;
  /** The fields that differ from the station already there (all of them on a create). */
  changes: string[];
  /** Set when the station cannot be switched on as asked; nothing is written. */
  blocked?: string;
  existing?: RadioStationRow;
  /** What the row will hold after this run, for the fields the command owns. */
  desired: {
    category: RoomCategory | null;
    language: string | null;
    playback: RadioPlayback | null;
    licenceName: string | null;
    licenceUrl: string | null;
  };
}

export async function planAttach(
  spec: StationSpec,
  options: { clearAdminDisable?: boolean },
  deps: AttachDeps,
): Promise<AttachPlan> {
  const profile = await deps.resolveProfile(spec.profile);
  if (!profile) throw new Error(`profile not found: ${spec.profile}`);

  const existing = await findRadioStationByProfile(profile.id);
  const category =
    spec.category ?? existing?.category ?? (await findLatestCategoryForHost(profile.id)) ?? null;
  const language = spec.language ?? existing?.language ?? profile.language ?? null;
  const desired = {
    category,
    language,
    playback: spec.playback ?? existing?.playback ?? null,
    licenceName: spec.licenceName ?? null,
    licenceUrl: spec.licenceUrl ?? null,
  };

  const changes: string[] = [];
  const differs = (field: string, now: unknown, next: unknown) => {
    if (!existing || now !== next) changes.push(field);
  };
  differs('stationName', existing?.stationName, spec.stationName);
  differs('officialSiteUrl', existing?.officialSiteUrl, spec.officialSiteUrl);
  differs('streamUrl', existing?.streamUrl, spec.streamUrl);
  differs('playback', existing?.playback ?? null, desired.playback);
  differs('category', existing?.category ?? null, desired.category);
  differs('language', existing?.language ?? null, desired.language);
  differs('licenceName', existing?.licenceName ?? null, desired.licenceName);
  differs('licenceUrl', existing?.licenceUrl ?? null, desired.licenceUrl);
  if (!existing?.termsCheckedAt && spec.termsChecked) changes.push('termsCheckedAt');
  if (!existing?.enabled) changes.push('enabled');

  let blocked: string | undefined;
  const termsCheckedAt = existing?.termsCheckedAt ?? (spec.termsChecked ? new Date() : null);
  const blocker = radioEnableBlocker({
    termsCheckedAt,
    adminDisabledAt: options.clearAdminDisable ? null : (existing?.adminDisabledAt ?? null),
  });
  if (blocker === 'terms_not_checked') blocked = 'termsChecked is required to switch a station on';
  if (blocker === 'admin_disabled') {
    blocked = 'an admin disabled this station; pass --clear-admin-disable to override';
  }

  return {
    spec,
    profileOxyUserId: profile.id,
    action: !existing ? 'create' : changes.length > 0 ? 'update' : 'unchanged',
    changes,
    blocked,
    existing,
    desired,
  };
}

export interface AttachResult {
  stationId: string;
  roomId: string | undefined;
  /** What the reconciler reported: `started`, `healthy`, `failed`, `waiting`. */
  reconcile: string;
}

/**
 * Write the plan and put the station on air. The station ends up `enabled`; if its
 * stream will not start right now that is not lost: the reconciler keeps trying
 * with a backoff, and the result says `failed`.
 */
export async function applyAttach(
  plan: AttachPlan,
  options: { operator: string; clearAdminDisable?: boolean },
): Promise<AttachResult> {
  if (plan.blocked) throw new Error(plan.blocked);
  const { spec, desired, existing } = plan;

  let station: RadioStationRow | undefined;
  let streamChanged = false;
  if (!existing) {
    station = await insertRadioStation({
      profileOxyUserId: plan.profileOxyUserId,
      stationName: spec.stationName,
      officialSiteUrl: spec.officialSiteUrl,
      streamUrl: spec.streamUrl,
      playback: desired.playback,
      licenceName: desired.licenceName,
      licenceUrl: desired.licenceUrl,
      category: desired.category,
      language: desired.language,
      termsCheckedAt: spec.termsChecked ? new Date() : null,
      createdByOxyUserId: options.operator,
    });
    if (!station) throw new Error('the profile got a station while this ran; run it again');
  } else {
    station = existing;
    const patch: UpdateRadioStationInput = {
      stationName: spec.stationName,
      officialSiteUrl: spec.officialSiteUrl,
      streamUrl: spec.streamUrl,
      playback: desired.playback,
      licenceName: desired.licenceName,
      licenceUrl: desired.licenceUrl,
      category: desired.category,
      language: desired.language,
      ...(station.termsCheckedAt || !spec.termsChecked ? {} : { termsCheckedAt: new Date() }),
      ...(options.clearAdminDisable ? { adminDisabledAt: null } : {}),
    };
    station = (await updateRadioStation(station.id, patch)) ?? station;
    // The room keeps its id: what it shows is updated in place, and an `ingress`
    // station whose stream changed gets the new ingress on the same room.
    await syncRadioRoom(station);
    streamChanged = plan.changes.includes('streamUrl') || plan.changes.includes('playback');
  }

  const enabled = await updateRadioStation(station.id, {
    enabled: true,
    lastErrorAt: null,
    failureCount: 0,
    retryAt: null,
  });
  const current = enabled ?? station;
  // An `ingress` station's new stream: replace the ingress on the room it already has.
  if (streamChanged && radioPlaybackMode(current) === 'ingress') await startRadioRoom(current);
  const reconcile = await reconcileRadioStation(current);
  const [roomId] = await findLiveRoomIdsForStation(station.id);
  return { stationId: station.id, roomId, reconcile };
}
