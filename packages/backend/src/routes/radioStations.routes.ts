import { Router, type Response } from 'express';
import { isLiveEntityId } from '@oxy.so/db';
import { getPrimaryLanguage } from '@oxy.so/core';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  countOpenRemovalRequests,
  deleteRadioStation,
  findRadioStationById,
  findRadioStationsClaimedBy,
  findRemovalRequestById,
  insertRadioStation,
  insertRemovalRequest,
  listRadioStations,
  listRemovalRequests,
  resolveRemovalRequest,
  toAdminRadioStation,
  toPublicRemovalRequest,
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
import { describeErrorSafely } from '../utils/error';
import { logger } from '../utils/logger';
import { getParam } from '../utils/reqParams';

/**
 * Radio stations: the admin attaches an official station's stream to a profile,
 * the station's claimed owner may switch it off or remove it, and anyone may ask
 * for it to come down ("Retirar").
 *
 * Who may do what:
 *  - attach, edit, enable, disable, remove, read the queue: `compliance.review`
 *    holders only (`/admin/...`). An admin's disable is instant and sticks: the
 *    owner cannot switch the station back on, only an admin can;
 *  - switch on/off or remove a station attached to their profile: the Oxy account
 *    an admin recorded as its claimant (`/:id/owner`);
 *  - ask for removal: anyone, with or without an account. A request only reaches
 *    the admin queue; it never takes anything down by itself, so it cannot be used
 *    to silence a station.
 *
 * Nothing here turns a station on as a side effect: attaching leaves it off, and
 * turning it on needs `termsCheckedAt` (an admin's record that the station's terms
 * allow it).
 */

/** Public: the only route anyone may call, with or without an account. */
const router = Router();

/** Mounted behind `oxy.middleware.auth()`: the owner's routes and the admin's. */
export const authRouter = Router();

const STATION_NAME_MAX = 120;
const URL_MAX = 2048;
const REASON_MAX = 1000;
const CONTACT_MAX = 200;
/** Requests one station may hold open at once; past it a new one is refused. */
const MAX_OPEN_REQUESTS_PER_STATION = 50;
const ADMIN_LIST_LIMIT = 200;

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

function parseText(value: unknown, field: string, max: number): Parsed<string> {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return { ok: false, message: `${field} is required` };
  }
  const trimmed = value.trim();
  if (trimmed.length > max) return { ok: false, message: `${field} is too long` };
  return { ok: true, value: trimmed };
}

/** An http(s) URL, which is all a link or a stream may be. */
function parseHttpUrl(value: unknown, field: string): Parsed<string> {
  const text = parseText(value, field, URL_MAX);
  if (!text.ok) return text;
  try {
    const { protocol } = new URL(text.value);
    if (protocol !== 'http:' && protocol !== 'https:') {
      return { ok: false, message: `${field} must be an http or https URL` };
    }
  } catch {
    return { ok: false, message: `${field} is not a valid URL` };
  }
  return { ok: true, value: text.value };
}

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

  const enabled = await updateRadioStation(station.id, { enabled: true, lastErrorAt: null });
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

// ── Anyone: "Retirar" ─────────────────────────────────────────────────────

/**
 * Ask for a radio room to come down
 * POST /api/radio-stations/:id/removal-requests
 * Body: { reason: string, contact?: string }
 *
 * Open to everyone, the station included; `contact` is how an admin can answer
 * someone without an account. The global rate limiter fronts it like every
 * public route, and a station holds at most {@link MAX_OPEN_REQUESTS_PER_STATION}
 * open requests.
 */
router.post('/:id/removal-requests', async (req: AuthRequest, res: Response) => {
  try {
    const station = await loadStation(req, res);
    if (!station) return;

    const reason = parseText(req.body?.reason, 'reason', REASON_MAX);
    if (!reason.ok) return res.status(400).json({ message: reason.message });
    let contact: string | undefined;
    if (req.body?.contact !== undefined && req.body.contact !== '') {
      const parsed = parseText(req.body.contact, 'contact', CONTACT_MAX);
      if (!parsed.ok) return res.status(400).json({ message: parsed.message });
      contact = parsed.value;
    }

    if ((await countOpenRemovalRequests(station.id)) >= MAX_OPEN_REQUESTS_PER_STATION) {
      return res.status(429).json({ message: 'This station already has many open requests' });
    }

    const request = await insertRemovalRequest({
      stationId: station.id,
      requesterOxyUserId: req.user?.id ?? null,
      contact: contact ?? null,
      reason: reason.value,
    });
    logger.info('Radio removal requested', { stationId: station.id, requestId: request.id });
    res.status(201).json({ message: 'Request received', id: request.id });
  } catch (error) {
    fail(res, req, 'Error sending the removal request', error);
  }
});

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
 *         language?, claimedByOxyUserId?, termsChecked? }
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

      let category = parseRoomCategory(body.category);
      if (body.category != null && !category) {
        return res.status(400).json({ message: 'category is not a known category' });
      }
      let language = parseLanguageCode(body.language);
      if (body.language != null && !language) {
        return res.status(400).json({ message: 'language must be a language code such as "es"' });
      }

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

      language ??= parseLanguageCode(getPrimaryLanguage(account));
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
        ['stationName', 'officialSiteUrl', 'streamUrl', 'category', 'language'].some(
          (key) => body[key] !== undefined,
        ) || body.termsChecked === false;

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
        const category = body.category === null ? null : parseRoomCategory(body.category);
        if (category === undefined) {
          return res.status(400).json({ message: 'category is not a known category' });
        }
        patch.category = category;
      }
      if (body.language !== undefined) {
        const language = body.language === null ? null : parseLanguageCode(body.language);
        if (language === undefined) {
          return res.status(400).json({ message: 'language must be a language code such as "es"' });
        }
        patch.language = language;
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

/** Admin: the open removal requests, oldest first. */
authRouter.get(
  '/admin/removal-requests',
  requireComplianceReviewer,
  async (req: AuthRequest, res: Response) => {
    try {
      const requests = await listRemovalRequests('open', ADMIN_LIST_LIMIT);
      res.json({ requests: requests.map(toPublicRemovalRequest) });
    } catch (error) {
      fail(res, req, 'Error reading removal requests', error);
    }
  },
);

/**
 * Admin: answer a request
 * POST /api/radio-stations/admin/removal-requests/:id/resolve
 * Body: { resolution: 'disabled' | 'dismissed' }
 * `disabled` also takes the station off air the way an admin disable does.
 */
authRouter.post(
  '/admin/removal-requests/:id/resolve',
  requireComplianceReviewer,
  async (req: AuthRequest, res: Response) => {
    try {
      const resolution = req.body?.resolution;
      if (resolution !== 'disabled' && resolution !== 'dismissed') {
        return res.status(400).json({ message: 'resolution must be "disabled" or "dismissed"' });
      }
      const id = getParam(req, 'id');
      const request = isLiveEntityId(id) ? await findRemovalRequestById(id) : undefined;
      if (!request) return res.status(404).json({ message: 'Request not found' });

      const resolved = await resolveRemovalRequest(
        request.id,
        resolution,
        complianceReviewerId(req),
      );
      if (!resolved) return res.status(409).json({ message: 'Request was already resolved' });

      if (resolution === 'disabled') {
        const station = await findRadioStationById(request.stationId);
        if (station) await disableStation(station, true);
      }
      res.json({ request: toPublicRemovalRequest(resolved) });
    } catch (error) {
      fail(res, req, 'Error resolving the removal request', error);
    }
  },
);

export default router;
