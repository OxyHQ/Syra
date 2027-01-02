import { pipeline } from 'node:stream';
import { Router, type Request, type Response } from 'express';
import { isLiveEntityId } from '@oxy.so/db';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  deleteRadioStation,
  findRadioStationById,
  radioPlaybackMode,
  findRadioStationsClaimedBy,
  insertRadioStation,
  listRadioStations,
  toAdminRadioStation,
  updateRadioStation,
  type RadioStationRow,
  type UpdateRadioStationInput,
} from '../db/rooms/radio';
import { findLatestCategoryForHost, parseLanguageCode, parseRoomCategory } from '../db/rooms/rooms';
import { complianceReviewerId, requireComplianceReviewer } from '../middleware/complianceReviewer';
import { oxy } from '../oxyClient';
import {
  radioEnableBlocker,
  startRadioRoom,
  stopRadioRooms,
} from '../services/radioStations/radioRooms';
import {
  STATION_NAME_MAX,
  parseHttpUrl,
  parseLicence,
  parseOptionalCategory,
  parseOptionalLanguage,
  parseText,
  profileLanguage,
} from '../services/radioStations/radioInput';
import { describeErrorSafely } from '../utils/error';
import { logger } from '../utils/logger';
import { getParam } from '../utils/reqParams';
import { fetchUpstreamFollowingRedirects } from '../utils/safeUpstreamFetch';

/**
 * Radio stations: the admin attaches an official station's stream to a profile,
 * and the station's claimed owner may switch it off or remove it.
 *
 * Who may do what:
 *  - attach, edit, enable, disable, remove: `compliance.review`
 *    holders only (`/admin/...`). An admin's disable is instant and sticks: the
 *    owner cannot switch the station back on, only an admin can;
 *  - switch on/off or remove a station attached to their profile: the Oxy account
 *    an admin recorded as its claimant (`/:id/owner`);
 *
 * Nothing here turns a station on as a side effect: attaching leaves it off, and
 * turning it on needs `termsCheckedAt` (an admin's record that the station's terms
 * allow it).
 */

// ── The stream relay ──────────────────────────────────────────────────────

/** Listeners one API instance relays at once; past it a new one is refused (503). */
export const MAX_RELAY_STREAMS = 200;
let activeRelays = 0;

/** The tests' view of the counter. */
export function relayStreamsInUse(): number {
  return activeRelays;
}

function isAudioContentType(value: unknown): boolean {
  const type = typeof value === 'string' ? (value.split(';')[0]?.trim().toLowerCase() ?? '') : '';
  return type.startsWith('audio/') || type === 'application/ogg';
}

/** Public: the one endpoint that passes a station's bytes through. Mounted on the public router. */
export const radioStreamRouter = Router();

/**
 * An `http:` station's stream, over HTTPS
 * GET /api/radio-stations/:id/stream
 *
 * For a stream a browser cannot play itself (`http:` on an `https:` page). Only a
 * registered, enabled station whose stream is `http:` answers; there
 * is no URL in the request, so it cannot be pointed anywhere. The upstream is fetched
 * through the same SSRF guard as every other outbound stream (every hop's address
 * checked, TLS verified for an `https:` upstream) and its bytes are written to the
 * listener as they arrive: nothing is recorded, cached (`no-store`), re-encoded or
 * edited, and the listener's address never reaches the station.
 */
radioStreamRouter.get('/:id/stream', async (req: Request, res: Response) => {
  const id = getParam(req, 'id');
  try {
    const station = isLiveEntityId(id) ? await findRadioStationById(id) : undefined;
    if (
      !station ||
      !station.enabled ||
      station.adminDisabledAt ||
      radioPlaybackMode(station) !== 'relay'
    ) {
      return res.status(404).json({ message: 'Radio station not found' });
    }
    if (activeRelays >= MAX_RELAY_STREAMS) {
      return res.status(503).json({ message: 'Too many listeners right now' });
    }

    // The listener going away ends the relay, whenever it happens: while the station is
    // still being reached, or mid-stream. It is the RESPONSE closing that says so
    // (`req` closes as soon as the request has been read, which would cut a stream that
    // is playing).
    const controller = new AbortController();
    let listenerGone = false;
    let upstreamBody: { destroy(): void } | undefined;
    res.on('close', () => {
      listenerGone = true;
      controller.abort();
      upstreamBody?.destroy();
    });

    const { response: upstream } = await fetchUpstreamFollowingRedirects(
      station.streamUrl,
      {},
      controller.signal,
      'stream',
    );
    upstreamBody = upstream;
    if (listenerGone) {
      upstream.destroy();
      return;
    }
    if (upstream.statusCode !== 200 || !isAudioContentType(upstream.headers['content-type'])) {
      upstream.destroy();
      return res.status(502).json({ message: 'The station is not answering as audio' });
    }

    res.status(200);
    res.setHeader('Content-Type', String(upstream.headers['content-type']));
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    activeRelays += 1;
    pipeline(upstream, res, () => {
      activeRelays -= 1;
      controller.abort();
    });
  } catch (error) {
    logger.warn('Radio relay failed', { stationId: id, error: describeErrorSafely(error) });
    if (!res.headersSent) res.status(502).json({ message: 'The station could not be reached' });
    else res.end();
  }
});

/** Mounted behind `oxy.middleware.auth()`: the owner's routes and the admin's. */
const authRouter = Router();

const ADMIN_LIST_LIMIT = 200;

/** A station by the id in the path, or the response that says there is none. */
async function loadStation(req: AuthRequest, res: Response): Promise<RadioStationRow | undefined> {
  const id = getParam(req, 'id');
  const station = isLiveEntityId(id) ? await findRadioStationById(id) : undefined;
  if (!station) res.status(404).json({ message: 'Radio station not found' });
  return station;
}

function fail(res: Response, req: AuthRequest, message: string, error: unknown): void {
  logger.error(message, {
    userId: req.user?.id,
    stationId: req.params.id,
    error: describeErrorSafely(error),
  });
  res.status(500).json({ message });
}

// ── Shared actions ────────────────────────────────────────────────────────

/**
 * Switch a station on and put it on air. Sends its own refusal and returns
 * `undefined` when it may not (terms not checked, disabled by an admin) or the
 * stream will not start; a failed start leaves the station off.
 */
async function enableStation(
  station: RadioStationRow,
  res: Response,
): Promise<RadioStationRow | undefined> {
  const blocker = radioEnableBlocker(station);
  if (blocker === 'admin_disabled') {
    res.status(403).json({
      message: 'This station was disabled by an administrator',
      code: 'radio_admin_disabled',
    });
    return undefined;
  }
  if (blocker === 'terms_not_checked') {
    res.status(409).json({
      message: "The station's terms have not been checked",
      code: 'radio_terms_not_checked',
    });
    return undefined;
  }

  const enabled = await updateRadioStation(station.id, {
    enabled: true,
    lastErrorAt: null,
    failureCount: 0,
    retryAt: null,
  });
  if (!enabled) {
    res.status(404).json({ message: 'Radio station not found' });
    return undefined;
  }
  const started = await startRadioRoom(enabled);
  if (!started.ok) {
    await updateRadioStation(station.id, { enabled: false });
    res.status(started.status).json({ message: started.message, code: 'radio_stream_unavailable' });
    return undefined;
  }
  return enabled;
}

/** Switch a station off and take its room down. `byAdmin` makes the disable stick. */
async function disableStation(
  station: RadioStationRow,
  byAdmin: boolean,
): Promise<RadioStationRow | undefined> {
  const disabled = await updateRadioStation(station.id, {
    enabled: false,
    ...(byAdmin ? { adminDisabledAt: new Date() } : {}),
  });
  await stopRadioRooms(station.id);
  return disabled;
}

/** Take a station down for good: its rooms end first, then the config and its requests go. */
async function removeStation(station: RadioStationRow): Promise<void> {
  await updateRadioStation(station.id, { enabled: false });
  await stopRadioRooms(station.id);
  await deleteRadioStation(station.id);
}

// ── The claimed owner ─────────────────────────────────────────────────────

/** The stations attached to profiles the caller claimed. */
authRouter.get('/mine', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });
    const stations = await findRadioStationsClaimedBy(userId);
    res.json({ stations: stations.map(toAdminRadioStation) });
  } catch (error) {
    fail(res, req, 'Error reading radio stations', error);
  }
});

/** The station, when the caller is the account recorded as its claimant. */
async function loadOwnedStation(
  req: AuthRequest,
  res: Response,
): Promise<RadioStationRow | undefined> {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ message: 'Unauthorized' });
    return undefined;
  }
  const station = await loadStation(req, res);
  if (!station) return undefined;
  if (station.claimedByOxyUserId !== userId) {
    res.status(403).json({ message: 'Only the owner of this profile can manage its radio' });
    return undefined;
  }
  return station;
}

/**
 * Owner: switch the radio on or off
 * PATCH /api/radio-stations/:id/owner
 * Body: { enabled: boolean }
 */
authRouter.patch('/:id/owner', async (req: AuthRequest, res: Response) => {
  try {
    const station = await loadOwnedStation(req, res);
    if (!station) return;
    if (typeof req.body?.enabled !== 'boolean') {
      return res.status(400).json({ message: 'enabled must be a boolean' });
    }

    const updated = req.body.enabled
      ? await enableStation(station, res)
      : await disableStation(station, false);
    if (updated) res.json({ station: toAdminRadioStation(updated) });
  } catch (error) {
    fail(res, req, 'Error updating the radio', error);
  }
});

/** Owner: remove the radio. DELETE /api/radio-stations/:id/owner */
authRouter.delete('/:id/owner', async (req: AuthRequest, res: Response) => {
  try {
    const station = await loadOwnedStation(req, res);
    if (!station) return;
    await removeStation(station);
    res.json({ message: 'Radio removed' });
  } catch (error) {
    fail(res, req, 'Error removing the radio', error);
  }
});

// ── Admin (`compliance.review`) ───────────────────────────────────────────

authRouter.get(
  '/admin/stations',
  requireComplianceReviewer,
  async (req: AuthRequest, res: Response) => {
    try {
      const stations = await listRadioStations(ADMIN_LIST_LIMIT);
      res.json({ stations: stations.map(toAdminRadioStation) });
    } catch (error) {
      fail(res, req, 'Error reading radio stations', error);
    }
  },
);

/**
 * Attach a station to a profile — always OFF.
 * POST /api/radio-stations/admin/stations
 * Body: { profileOxyUserId, stationName, officialSiteUrl, streamUrl, category?,
 *         language?, licenceName?, licenceUrl?, claimedByOxyUserId?, termsChecked? }
 *
 * The profile must be an existing Oxy account (an imported profile is one). A
 * category or language left out is inferred from it, like a room's.
 */
authRouter.post(
  '/admin/stations',
  requireComplianceReviewer,
  async (req: AuthRequest, res: Response) => {
    try {
      const body = req.body ?? {};
      const profile = parseText(body.profileOxyUserId, 'profileOxyUserId', 128);
      const name = parseText(body.stationName, 'stationName', STATION_NAME_MAX);
      const site = parseHttpUrl(body.officialSiteUrl, 'officialSiteUrl');
      const stream = parseHttpUrl(body.streamUrl, 'streamUrl');
      const invalid = [profile, name, site, stream].find((parsed) => !parsed.ok);
      if (invalid && !invalid.ok) return res.status(400).json({ message: invalid.message });
      if (!profile.ok || !name.ok || !site.ok || !stream.ok) return;

      const parsedCategory = parseOptionalCategory(body.category);
      if (!parsedCategory.ok) return res.status(400).json({ message: parsedCategory.message });
      const parsedLanguage = parseOptionalLanguage(body.language);
      if (!parsedLanguage.ok) return res.status(400).json({ message: parsedLanguage.message });
      const licence = parseLicence(body.licenceName, body.licenceUrl);
      if (!licence.ok) return res.status(400).json({ message: licence.message });
      let category = parsedCategory.value;
      let language = parsedLanguage.value;

      let account;
      try {
        [account] = await oxy.users.getMany([profile.value]);
      } catch (error) {
        logger.warn('Could not read the profile for a radio station', {
          error: describeErrorSafely(error),
        });
        return res.status(503).json({ message: 'The profile could not be read' });
      }
      if (!account) return res.status(404).json({ message: 'Profile not found' });

      language ??= profileLanguage(account);
      category ??= await findLatestCategoryForHost(profile.value);

      const station = await insertRadioStation({
        profileOxyUserId: profile.value,
        claimedByOxyUserId:
          typeof body.claimedByOxyUserId === 'string' && body.claimedByOxyUserId
            ? body.claimedByOxyUserId
            : null,
        stationName: name.value,
        officialSiteUrl: site.value,
        streamUrl: stream.value,
        licenceName: licence.value?.name ?? null,
        licenceUrl: licence.value?.url ?? null,
        category,
        language,
        termsCheckedAt: body.termsChecked === true ? new Date() : null,
        createdByOxyUserId: complianceReviewerId(req),
      });
      if (!station) {
        return res.status(409).json({ message: 'This profile already has a radio station' });
      }
      res.status(201).json({ station: toAdminRadioStation(station) });
    } catch (error) {
      fail(res, req, 'Error attaching the radio station', error);
    }
  },
);

/**
 * Edit a station
 * PATCH /api/radio-stations/admin/stations/:id
 * Body: any of { stationName, officialSiteUrl, streamUrl, category, language,
 *         claimedByOxyUserId, termsChecked }
 *
 * Everything but the claimant and a confirmed `termsChecked: true` needs the
 * station switched off first (409): the live room is built from these fields, and
 * a half-edited broadcast is worse than a short pause. `termsChecked: false`
 * withdraws the confirmation and switches the station off with it.
 */
authRouter.patch(
  '/admin/stations/:id',
  requireComplianceReviewer,
  async (req: AuthRequest, res: Response) => {
    try {
      const station = await loadStation(req, res);
      if (!station) return;
      const body = req.body ?? {};
      const patch: UpdateRadioStationInput = {};
      const editsBroadcast =
        [
          'stationName',
          'officialSiteUrl',
          'streamUrl',
          'category',
          'language',
          'licenceName',
          'licenceUrl',
        ].some((key) => body[key] !== undefined) || body.termsChecked === false;

      if (body.stationName !== undefined) {
        const parsed = parseText(body.stationName, 'stationName', STATION_NAME_MAX);
        if (!parsed.ok) return res.status(400).json({ message: parsed.message });
        patch.stationName = parsed.value;
      }
      if (body.officialSiteUrl !== undefined) {
        const parsed = parseHttpUrl(body.officialSiteUrl, 'officialSiteUrl');
        if (!parsed.ok) return res.status(400).json({ message: parsed.message });
        patch.officialSiteUrl = parsed.value;
      }
      if (body.streamUrl !== undefined) {
        const parsed = parseHttpUrl(body.streamUrl, 'streamUrl');
        if (!parsed.ok) return res.status(400).json({ message: parsed.message });
        patch.streamUrl = parsed.value;
      }
      if (body.category !== undefined) {
        const category = body.category === null ? null : parseOptionalCategory(body.category);
        if (category !== null && !category.ok) {
          return res.status(400).json({ message: category.message });
        }
        patch.category = category === null ? null : (category.value ?? null);
      }
      if (body.language !== undefined) {
        const language = body.language === null ? null : parseOptionalLanguage(body.language);
        if (language !== null && !language.ok) {
          return res.status(400).json({ message: language.message });
        }
        patch.language = language === null ? null : (language.value ?? null);
      }
      if (body.licenceName !== undefined || body.licenceUrl !== undefined) {
        const licence = parseLicence(body.licenceName, body.licenceUrl);
        if (!licence.ok) return res.status(400).json({ message: licence.message });
        patch.licenceName = licence.value?.name ?? null;
        patch.licenceUrl = licence.value?.url ?? null;
      }
      if (body.claimedByOxyUserId !== undefined) {
        if (body.claimedByOxyUserId !== null && typeof body.claimedByOxyUserId !== 'string') {
          return res.status(400).json({ message: 'claimedByOxyUserId must be a string or null' });
        }
        patch.claimedByOxyUserId = body.claimedByOxyUserId || null;
      }
      if (body.termsChecked !== undefined) {
        if (typeof body.termsChecked !== 'boolean') {
          return res.status(400).json({ message: 'termsChecked must be a boolean' });
        }
        patch.termsCheckedAt = body.termsChecked ? (station.termsCheckedAt ?? new Date()) : null;
      }

      if (station.enabled && editsBroadcast) {
        return res.status(409).json({
          message: 'Disable the station before editing it',
          code: 'radio_enabled',
        });
      }

      const updated = await updateRadioStation(station.id, patch);
      if (!updated) return res.status(404).json({ message: 'Radio station not found' });
      res.json({ station: toAdminRadioStation(updated) });
    } catch (error) {
      fail(res, req, 'Error editing the radio station', error);
    }
  },
);

/** Admin: put a station on air; clears an earlier admin disable. */
authRouter.post(
  '/admin/stations/:id/enable',
  requireComplianceReviewer,
  async (req: AuthRequest, res: Response) => {
    try {
      const station = await loadStation(req, res);
      if (!station) return;
      const cleared = station.adminDisabledAt
        ? ((await updateRadioStation(station.id, { adminDisabledAt: null })) ?? station)
        : station;
      const enabled = await enableStation(cleared, res);
      if (enabled) res.json({ station: toAdminRadioStation(enabled) });
    } catch (error) {
      fail(res, req, 'Error enabling the radio station', error);
    }
  },
);

/** Admin: take a station off air NOW; the owner cannot put it back. */
authRouter.post(
  '/admin/stations/:id/disable',
  requireComplianceReviewer,
  async (req: AuthRequest, res: Response) => {
    try {
      const station = await loadStation(req, res);
      if (!station) return;
      const disabled = await disableStation(station, true);
      logger.info('Radio station disabled by an admin', {
        stationId: station.id,
        adminId: complianceReviewerId(req),
      });
      res.json({ station: disabled ? toAdminRadioStation(disabled) : undefined });
    } catch (error) {
      fail(res, req, 'Error disabling the radio station', error);
    }
  },
);

authRouter.delete(
  '/admin/stations/:id',
  requireComplianceReviewer,
  async (req: AuthRequest, res: Response) => {
    try {
      const station = await loadStation(req, res);
      if (!station) return;
      await removeStation(station);
      res.json({ message: 'Radio station removed' });
    } catch (error) {
      fail(res, req, 'Error removing the radio station', error);
    }
  },
);

export default authRouter;
