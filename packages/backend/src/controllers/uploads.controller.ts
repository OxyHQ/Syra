import { operatorOf, resumeLockerCopy } from '../services/oxyFiles/actingFor';
/**
 * Listener uploads — the private locker, and the door to the public catalogue.
 *
 * `POST /api/uploads` is the routing brain of the whole feature. The order of its
 * steps is load-bearing, not stylistic:
 *
 *   extract → dedup → screen → route
 *
 * Dedup runs BEFORE anything is stored, because the single best outcome for a
 * file that is already in the public catalogue is that its bytes are never
 * transferred at all: the uploader gets the catalogue track added to their
 * library, which is legally the cleanest result available and costs Syra nothing.
 * Screening runs before routing because the destination decides how much evidence
 * a file needs, and a file that names its purchaser in an iTunes atom is refused
 * the public path however clean everything else looks.
 *
 * Four outcomes, and the asymmetry between two of them is deliberate:
 *
 *  - a private upload with NO resolved artist is VALID. A locker exists for
 *    exactly the uncatalogued, badly-tagged material people want to preserve, and
 *    refusing it would refuse the reason the locker exists.
 *  - a public contribution with no resolved artist is REJECTED, explicitly, with
 *    a machine-readable code — never silently downgraded to the locker. Without
 *    an artist there is no attribution, no profile for the real artist to claim,
 *    and nobody to address a takedown to; the uploader is told what the file is
 *    missing rather than having their stated intent quietly changed.
 *
 * The locker never becomes catalogue by accident: `UserUpload` is a separate
 * collection, no catalogue query reads it, and the DTO that leaves this file
 * ({@link toUploadTrackDto}) carries no S3 key — not the source object, not the
 * HLS manifests. The only way to hear a locker file is
 * `GET /api/uploads/:id/stream`, whose owner check is part of the query that
 * loads the document rather than a branch after it.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { and, eq, sql } from 'drizzle-orm';
import { describeDriverError, isLiveEntityId, isUniqueViolation, uuidv7 } from '@oxy.so/db';
import sharp from 'sharp';
import type { Response, NextFunction } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { getRequiredOxyUserId } from '@oxy.so/core/server';
import {
  buildAlbumKey,
  isDenylistedAlbumName,
  normalizeIsrc,
  uploadTrackRequestSchema,
  updateUserUploadRequestSchema,
  type AudioFormat,
  type UploadBlockedReason,
  type UploadOutcome,
  type UserUploadAsTrack,
  normalizeNameKey,
} from '@syra/shared-types';

import { env } from '../config/env';
import { getS3LockerAudioKey } from '../services/oxyFiles/audioStorage';
import { getDb, isDriverError, isPostgresConnected } from '../db/postgres';
import { albums, catalogEntities, imageAssets, trackCredits, tracks } from '../db/schema/catalog';
import { trackKeys } from '../db/schema/trackKeys';
import { userUploads } from '../db/schema/creators';
import { indexTrackAcoustically } from '../db/catalog/fingerprints';
import { recordAttestation } from '../db/creators/attestations';
import {
  deleteUploads,
  findOwnedUpload,
  findOwnedUploadForPromotion,
  findOwnedUploadIncludingDeleted,
  findUploadHoldingHashSlot,
  listLockerAlbums,
  listOwnedUploads,
  loadUploadHls,
  setUploadProvenanceMarkers,
  UPLOAD_COLUMNS,
  type UploadRow,
} from '../db/creators/uploads';
import { toUploadTrackDto, uploadImageIds } from '../db/creators/serialize';
import { loadImageVariants } from '../db/catalog/hydrate';
import { primaryTrackGenre } from '../db/catalog/genres';

import {
  extractMetadata,
  type ExtractedMetadata,
  type ExtractedPicture,
} from '../services/uploads/extractMetadata';
import { fingerprintFile, type Fingerprint } from '../services/uploads/fingerprint';
import {
  identifyRecording,
  type AcousticIdentity,
  type AcoustidArtist,
} from '../services/uploads/acoustid';
import { buildTrackCredits } from '../services/uploads/buildTrackCredits';
import { discoverIsrc, verifyIsrcClaim, type IsrcRecording } from '../services/uploads/isrcLookup';
import { findArtistMbidByIsrc } from '../services/uploads/musicbrainzLookup';
import { enqueueArtistEnrichment } from '../services/ingest/ingestQueue';
import {
  collectProvenanceSignals,
  type ProvenanceContext,
  type ScreeningReport,
} from '../services/uploads/provenanceSignals';
import { matchCatalog } from '../services/uploads/matchCatalog';
import { ensureContributedArtist, resolveArtist } from '../services/uploads/resolveArtist';
import {
  classifyAlbumType,
  ensureContributedAlbum,
  resolveAlbum,
} from '../services/uploads/resolveAlbum';
import { evaluatePublicContribution } from '../services/compliance/contributionPolicy';
import { deleteUploadStoredObjects } from '../services/compliance/takedown';
import { computeUploadExpiry, recordUploadPlay } from '../services/uploads/expirySweeper';

import { openAudioObject, putSourceAudio } from '../services/oxyFiles/audioStorage';
import { audioIntake, multipartAudioParser } from '../services/uploads/directAudioUpload';
import { decideOxyPlayback } from '../services/stream/oxyPlayback';
import { uploadTrackAudio } from '../services/audioStorageService';
import { enqueueIngest, enqueueUploadIngest } from '../services/ingest/ingestQueue';
import { LOCKER_HLS_BITRATES_KBPS } from '../services/ingest/hlsPackager';
import { mintStreamToken, verifyStreamToken } from '../services/stream/streamToken';
import {
  buildMasterPlaylistFor,
  buildVariantPlaylistFor,
} from '../services/stream/manifestService';

import { logger } from '../utils/logger';
import { getErrorMessage, getErrorStack } from '../utils/error';
import { getParam, parseBoundedLimit, parseOffset } from '../utils/reqParams';
import { normalizeImageRef } from '../db/catalog/serialize';
import { getStoredImageColors } from '../utils/imageColors';
import { storeImageAsset } from '../services/imageAssetService';

// ── Constants ────────────────────────────────────────────────────────────────

const CONTENT_TYPE_OCTET_STREAM = 'application/octet-stream';
const CONTENT_TYPE_HLS_PLAYLIST = 'application/vnd.apple.mpegurl';
const CACHE_CONTROL_NO_STORE = 'no-store';
const CACHE_CONTROL_PRIVATE_SHORT = 'private, max-age=300';

/** Same session length as catalogue playback: play, pause, resume on one token. */
const LOCKER_STREAM_SESSION_TTL_SEC = 3600;

/**
 * The bitrate cap for a locker stream is the locker ladder itself — the user's
 * subscription entitlement is deliberately NOT applied here.
 *
 * Entitlement gates CATALOGUE quality, which is Syra's distribution of somebody
 * else's recording. A locker file is the listener's own upload, stored at their
 * instruction, and there is nothing to upsell them to: the ladder has one rung.
 * Applying the catalogue cap would also mean a data-saver listener (forced to
 * 96 kbps) received a master playlist with no renditions at all — their own file,
 * silently unplayable.
 */
const LOCKER_MAX_BITRATE_KBPS = Math.max(...LOCKER_HLS_BITRATES_KBPS);

/**
 * The audio of a locker upload: a multipart file (`audioFile`) or, for a file
 * sent straight to storage, `uploadId` — `services/uploads/directAudioUpload`
 * owns both ways in, the cap and the type allowlist (shared with the creator
 * upload, so the two cannot drift on what Syra accepts).
 */
const lockerUpload = multipartAudioParser('locker');

// ── Serialisation ────────────────────────────────────────────────────────────
//
// `toUploadTrackDto` lives in `db/creators/serialize.ts` now, beside the rows it
// serialises and beside the `image_assets` lookup it needs — the same place
// every other vertical keeps its serializer, and what lets `queue.controller`
// read it without importing this file. It is still a hand-written allowlist and
// still the boundary that keeps every storage key server-side; see its own doc
// comment for what it deliberately omits.

// ── Request parsing ──────────────────────────────────────────────────────────

/**
 * Multipart carries every field as a string, so numbers, booleans and lists have
 * to be recovered before the shared schema sees them.
 *
 * Recovered, not coerced away: a `trackNumber` of `"side b"` becomes `NaN` and
 * fails the schema loudly, rather than being dropped and leaving the uploader
 * wondering where their track number went.
 */
function normalizeMultipartFields(body: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...body };

  for (const key of ['trackNumber', 'discNumber', 'year'] as const) {
    const value = normalized[key];
    if (typeof value === 'string' && value.trim() !== '') {
      normalized[key] = Number(value);
    }
  }

  if (typeof normalized.isExplicit === 'string') {
    normalized.isExplicit = normalized.isExplicit === 'true';
  }

  if (typeof normalized.genres === 'string') {
    normalized.genres = normalized.genres
      .split(',')
      .map((genre) => genre.trim())
      .filter(Boolean);
  }

  return normalized;
}

/** An uploader-supplied override wins over the file's tags; absent keeps the tag. */
function preferOverride(
  override: string | undefined,
  extracted: string | undefined,
): string | undefined {
  const trimmed = override?.trim();
  return trimmed ? trimmed : extracted;
}

// ── Acoustic identification ──────────────────────────────────────────────────

/**
 * Ask AcoustID what recording this audio is, when there is anything to ask
 * about. Shared by the two paths that publish — the direct upload and the
 * promote — so the precondition is stated once.
 *
 * No fingerprint means no question to put: `fpcalc` produces nothing at all
 * below about 2.6 s and fails on some inputs outright, and spending a request on
 * an empty fingerprint would burn budget to be told nothing.
 *
 * `undefined` — no fingerprint, no key, no budget, service down, or nothing
 * above the score threshold — leaves every existing refusal exactly as it was.
 */
async function identifyForPublication(
  fingerprint: Fingerprint | undefined,
): Promise<AcousticIdentity | undefined> {
  if (!fingerprint) return undefined;
  return identifyRecording(fingerprint);
}

/**
 * Tier 3 of identification: the ISRC the UPLOADER supplied, checked against the
 * file they uploaded.
 *
 * The tier order is a precedence of evidence, and it runs strictly downhill:
 *
 *  1. the file's own `TSRC`/`ISRC` tag — the recording's own declaration;
 *  2. the acoustic match — what the audio itself resolves to;
 *  3. this — what a person typed into a text box.
 *
 * Which is why the first thing this does is stand down. An ISRC already
 * identified by either tier above ENDS the question: a file that declares a code
 * is not overridden by a typed one, and a disagreement between the two is
 * evidence about the file rather than a correction to it. It is logged and the
 * declared code stands.
 *
 * When the claim IS consulted, it is never simply believed. The only reason this
 * tier can exist at all is that `verifyIsrcClaim` can refuse it: an accepted
 * fabrication would put a stranger's recording identifier on a track, which
 * `resolveArtist` tier 1 turns into a HIGH-confidence link to that stranger's
 * artist profile — a wrong link is an accusation, and one nothing downstream can
 * tell from a right one.
 *
 * Returns the recording on acceptance (its facts fill the gaps the file left),
 * nothing when there is no claim to consider, and a refusal otherwise.
 */
async function verifyClaimedIsrc(params: {
  /** What the uploader typed, already normalised and format-checked by the schema. */
  claimed: string | undefined;
  /** What tiers 1 and 2 produced, if anything. */
  identified: string | undefined;
  metadata: ExtractedMetadata;
  report: ScreeningReport;
}): Promise<
  | {
      accepted: true;
      recording?: IsrcRecording;
      /**
       * False when the claim identified the artist but NOT this recording — the
       * recording's facts may be used, its code may not be written. Absent means
       * the usual case, where the code names this audio.
       */
      identifiesRecording?: false;
    }
  | { accepted: false; status: number; outcome: UploadOutcome }
> {
  const { claimed, identified, metadata, report } = params;
  if (!claimed) return { accepted: true };

  if (identified) {
    // Compared through the shared normaliser, because a `TSRC` frame is free to
    // carry the hyphenated spelling the code is printed in — and reporting
    // `ES-A09-26-07944` as contradicting `ESA092607944` would be a fabricated
    // disagreement in the one record anybody would consult about a real one.
    if (normalizeIsrc(identified) !== claimed) {
      logger.info('[uploads] the uploader supplied an ISRC that the file already contradicts', {
        identified: normalizeIsrc(identified),
        claimed,
      });
    }
    return { accepted: true };
  }

  const refuse = (code: UploadBlockedReason, message: string) => ({
    accepted: false as const,
    status: 422,
    outcome: { outcome: 'blocked' as const, code, message, markers: report.markers },
  });

  const verdict = await verifyIsrcClaim(claimed, {
    // `ffprobe`'s measurement, which is the one input to this decision that
    // nobody typed — see `ISRC_DURATION_TOLERANCE_SEC`.
    durationSec: metadata.technical.durationSec,
    // The FILE's own tags, never the uploader's override fields: a value typed
    // on the same form as the claim is the same person asserting the same thing
    // twice, and corroborates nothing.
    title: metadata.title,
    artistName: metadata.artistName,
    albumArtistName: metadata.albumArtistName,
  });

  if (verdict.status === 'unverifiable') {
    logger.info('[uploads] a supplied ISRC could not be checked', {
      claimed,
      reason: verdict.reason,
    });
    return refuse(
      'isrc_unverifiable',
      `${claimed} could not be found in any recording database, so there is nothing to ` +
        'check it against. Confirm the code with whoever registered the recording, or keep ' +
        'the file in your private library instead.',
    );
  }

  /**
   * A duration-only disagreement identifies the ARTIST without identifying the
   * RECORDING, and those deserve different answers.
   *
   * The whole reason the public path demands an identifier is attribution: a
   * name matched loosely links a track to a stranger's profile, and
   * `resolveArtist` tier 1 reads a code as HIGH confidence. When the claimed
   * code resolves to a recording whose title AND artist both agree with the
   * file's own tags, that danger is already answered twice over — the artist is
   * corroborated. What remains unproven is only whether this is that exact
   * recording, and a released work routinely exists as several: album cut,
   * single edit, radio version, each with its own code and its own length.
   *
   * Refusing the upload for that treated a metadata imprecision as a
   * misattribution risk, and rejected files whose provenance was never in
   * doubt. So the claim is accepted for what it proves and not for what it does
   * not: the recording travels on, supplying the artist and the release facts,
   * and the ISRC is deliberately NOT persisted — Syra never asserts that this
   * audio is a recording it has measured to be a different length.
   *
   * The uploader is told, because a track published without its identifier is
   * worth knowing about, and because the honest fix is the code for THIS edit.
   */
  if (verdict.status === 'mismatch' && verdict.disagreed.join() === 'duration') {
    logger.info('[uploads] an ISRC claim matched the artist but not the recording', {
      claimed,
      fileDurationSec: Math.round(metadata.technical.durationSec),
      registeredDurationSec: Math.round(verdict.recording.durationSec),
    });
    return { accepted: true, recording: verdict.recording, identifiesRecording: false };
  }

  if (verdict.status === 'mismatch') {
    /**
     * Naming what disagreed is what separates a mistyped character from a code
     * copied off the wrong row of a distributor's catalogue — two different
     * mistakes with two different fixes. The name half is reported as the pair
     * it was tested as ("title or artist"), because either one alone would have
     * satisfied the rule, so neither one alone is what failed.
     */
    const disagreed = verdict.disagreed.includes('duration') ? ['length'] : [];
    const names = verdict.disagreed.filter((field) => field !== 'duration');
    if (names.length > 0) disagreed.push(names.join(' or '));

    const registered = [verdict.recording.title, verdict.recording.artistName]
      .filter(Boolean)
      .join(' — ');

    /**
     * BOTH lengths, never just the registered one.
     *
     * Stating only what the code names left the reader unable to see the size of
     * the disagreement — the difference between a two-second master variation
     * and a seventy-second one is the difference between "widen the tolerance"
     * and "this is a different recording, or an incomplete download", and only
     * the second number distinguishes them. Reported observed-then-registered so
     * the file the uploader is holding comes first.
     */
    const lengths =
      `${Math.round(metadata.technical.durationSec)}s here against ` +
      `${Math.round(verdict.recording.durationSec)}s registered`;

    return refuse(
      'isrc_mismatch',
      `${claimed} belongs to a different recording — ` +
        `${registered || 'one this file does not match'}. It disagrees with ` +
        `this file's ${disagreed.join(' and ')}` +
        `${verdict.disagreed.includes('duration') ? ` (${lengths})` : ''}. ` +
        'Check the code, or keep the file in your private library instead.',
    );
  }

  return { accepted: true, recording: verdict.recording };
}

/**
 * The identification as the provenance scorer reads it.
 *
 * Only the evidence half travels: the scorer is told what the recording IS and
 * how widely it was released, and never the identifiers recovered from it. What
 * the audio proves and what we then fill into the file's gaps are two different
 * facts, and merging them would let this feature manufacture evidence against an
 * uploader — a file whose MusicBrainz ids WE supplied would score as "tagged
 * against MusicBrainz", a marker that is supposed to mean the uploader's tagger
 * did it.
 */
function acousticEvidence(
  identity: AcousticIdentity | undefined,
): Pick<ProvenanceContext, 'acousticIdentityMatch'> {
  if (!identity) return {};
  return {
    acousticIdentityMatch: {
      recordingMbid: identity.recordingMbid,
      score: identity.score,
      title: identity.title,
      artistName: identity.artistName,
      releaseCount: identity.releaseCount,
    },
  };
}

// ── Embedded artwork ─────────────────────────────────────────────────────────

/**
 * Below this, an embedded image is stored and shown in the owner's own library
 * but is NOT promoted to catalog cover art.
 *
 * Plenty of files carry a 200×200 thumbnail that looks fine in a tag editor and
 * blurry on an album page. Promoting one is not reversible in practice — it
 * becomes the artwork every listener sees, and nothing later knows it was a
 * thumbnail.
 *
 * 300, lowered from 500 deliberately. The floor is a QUALITY judgement, not a
 * correctness one, and 500 was refusing real releases: a distributor-embedded
 * 300×300 front cover is what a legitimate rights-holder's own file commonly
 * carries, and rejecting it pushed them toward copying artwork from a streaming
 * service's CDN — which is the one thing that is genuinely not ours to take.
 * Better a slightly soft cover the uploader owns than a sharp one they do not.
 */
const MIN_CATALOG_COVER_ART_PX = 300;

/**
 * How long an upload may wait for the artist id that unlocks a licensed photo.
 *
 * Deliberately far below the enrichment client's own 15s ceiling: this runs in
 * the user's request, and the value it fetches only affects a photograph that
 * arrives later anyway.
 */
const ARTIST_MBID_LOOKUP_BUDGET_MS = 2_000;

/**
 * Picture types that are a PERSON, not a release.
 *
 * ID3 and FLAC both carry a type byte, and `0x07`/`0x08`/`0x0A` mean soloist,
 * artist and band. Those must never be auto-published: turning "a photo that
 * happened to be in this MP3" into an artist profile picture puts uploaded
 * content on a page across the whole site, which is a different act from
 * attaching cover art to the release it belongs to.
 */
const ARTIST_PICTURE_TYPE_KEYWORDS = [
  'artist',
  'performer',
  'soloist',
  'band',
  'orchestra',
  'conductor',
  'composer',
  'lyricist',
];

/**
 * The one picture that is this release's front cover, or nothing.
 *
 * Never falls back to an arbitrary picture: a back cover, a disc face or a band
 * photo are all real picture types and none of them is the artwork. The untyped
 * case is the M4A container, which carries a bare list with no type enum at all,
 * so its first image is the cover by convention.
 */
function selectEmbeddedCoverArt(pictures: ExtractedPicture[]): ExtractedPicture | undefined {
  const front = pictures.find((picture) => picture.type?.toLowerCase().includes('front'));
  if (front) return front;
  return pictures.find((picture) => !picture.type);
}

/** True for a picture whose declared type is a person rather than a release. */
export function isArtistPicture(picture: ExtractedPicture): boolean {
  const type = picture.type?.toLowerCase() ?? '';
  return ARTIST_PICTURE_TYPE_KEYWORDS.some((keyword) => type.includes(keyword));
}

/**
 * May an ALREADY-STORED image be used as catalog artwork?
 *
 * Asked on the promote path, where the cover was stored when the file entered
 * the locker and its dimensions are recorded rather than re-measured. An image
 * with no recorded dimensions is treated as ineligible: unknown is not a reason
 * to promote something to a page everybody sees.
 */
async function isCatalogEligibleImage(imageId: string | undefined): Promise<boolean> {
  if (!imageId) return false;
  const [asset] = await getDb()
    .select({ width: imageAssets.width, height: imageAssets.height })
    .from(imageAssets)
    .where(eq(imageAssets.id, imageId))
    .limit(1);

  // `null`, not `undefined`, is what an unmeasured image reads as now — and
  // both halves are still required: unknown is not a reason to promote
  // something to a page everybody sees.
  return (
    asset !== undefined &&
    asset.width !== null &&
    asset.height !== null &&
    asset.width >= MIN_CATALOG_COVER_ART_PX &&
    asset.height >= MIN_CATALOG_COVER_ART_PX
  );
}

interface StoredCoverArt {
  /** ImageAsset id — the only form cover art is ever referenced by. */
  imageId: string;
  width?: number;
  height?: number;
  /** Whether it clears {@link MIN_CATALOG_COVER_ART_PX} and may become catalog artwork. */
  catalogEligible: boolean;
}

/**
 * Store a file's embedded front cover as an image asset.
 *
 * Returns undefined — never throws — when the file carries no usable cover or
 * the bytes will not decode: artwork is the least important thing about an
 * upload, and losing a whole upload because its APIC frame was malformed would
 * be a bad trade.
 */
async function storeEmbeddedCoverArt(
  metadata: ExtractedMetadata,
  uploaderOxyUserId: string,
  operatorOxyUserId: string | null,
): Promise<StoredCoverArt | undefined> {
  const picture = selectEmbeddedCoverArt(metadata.pictures);
  if (!picture || isArtistPicture(picture)) return undefined;

  try {
    const probed = await sharp(picture.data).metadata();
    const { width, height } = probed;
    // The uploader's file, in their own Oxy account (ADR 0043) — the artwork
    // arrived inside THEIR upload.
    const stored = await storeImageAsset({
      buffer: picture.data,
      filename: `cover.${probed.format ?? 'jpg'}`,
      contentType: picture.mimeType,
      ownerType: 'upload',
      uploadedBy: uploaderOxyUserId,
      operatorOxyUserId,
    });

    return {
      imageId: stored.id,
      width,
      height,
      catalogEligible:
        width !== undefined &&
        height !== undefined &&
        width >= MIN_CATALOG_COVER_ART_PX &&
        height >= MIN_CATALOG_COVER_ART_PX,
    };
  } catch (err) {
    // `sharp` on one side, an `image_assets` INSERT on the other — the branch
    // is what keeps a malformed APIC frame's real reason readable while
    // withholding the statement when it was the write that failed.
    if (isDriverError(err)) {
      logger.warn('[uploads] could not store embedded cover art', {
        driver: describeDriverError(err),
      });
    } else {
      logger.warn('[uploads] could not store embedded cover art', {
        message: getErrorMessage(err),
      });
    }
    return undefined;
  }
}

// ── Access ───────────────────────────────────────────────────────────────────

type UploadAccess = { ok: true; ownerOxyUserId: string; maxBitrateKbps: number } | { ok: false };

/**
 * Who is asking for this locker file's media, by session or by stream token.
 *
 * The identity it returns is used as a QUERY FILTER, never as a comparison after
 * the fact — every loader below finds the document by `{ _id, ownerOxyUserId }`
 * together. A wrong owner therefore produces "not found", which is also the right
 * answer for privacy: a stranger must not be able to tell a locker id apart from
 * a nonexistent one.
 *
 * A stream token is bound to its subject id at mint time, so a token minted for a
 * catalogue track cannot authorise an upload (different ObjectId), and a token
 * minted for somebody else's upload carries their user id and therefore matches
 * no document of this caller's.
 */
function resolveUploadAccess(req: AuthRequest, uploadId: string): UploadAccess {
  const rawToken = req.query?.t;
  if (typeof rawToken === 'string' && rawToken) {
    const claims = verifyStreamToken(rawToken);
    if (claims && claims.trackId === uploadId && claims.userId) {
      return {
        ok: true,
        ownerOxyUserId: claims.userId,
        maxBitrateKbps: claims.maxBitrateKbps,
      };
    }
  }

  if (req.user?.id) {
    return { ok: true, ownerOxyUserId: req.user.id, maxBitrateKbps: LOCKER_MAX_BITRATE_KBPS };
  }

  return { ok: false };
}

// `findOwnedUpload` is `db/creators/uploads.ts`'s, imported above: the owner
// check is part of the query there for the same reason it was here, and the
// sweeper and the purge need the identical predicate.

// ── Storage ──────────────────────────────────────────────────────────────────

interface StoredLocker {
  stored: UploadRow;
}

interface DuplicateLocker {
  duplicateUploadId: string;
}

interface StoreLockerParams {
  ownerOxyUserId: string;
  /** The person operating the owner's account (an organization), when it is not theirs. */
  operatorOxyUserId: string | null;
  metadata: ExtractedMetadata;
  overrides: {
    title?: string;
    artistName?: string;
    albumName?: string;
    trackNumber?: number;
    discNumber?: number;
    year?: number;
    genres?: string[];
    coverArt?: string;
  };
  format: AudioFormat;
  filePath: string;
  /**
   * The name the uploader's file actually had.
   *
   * NOT derivable from `filePath`: multer writes to a temp path whose basename is
   * a random hash, so falling back to it gives an untagged file a title like
   * `0a89647fda60ee8d18086f7a73180de7`. The original name is the only
   * human-meaningful thing left when a file carries no title tag at all — which
   * is exactly the material a locker exists for.
   */
  originalName: string;
  fingerprint?: Fingerprint;
  report: ScreeningReport;
  resolvedArtistId?: string;
}

/**
 * Persist a locker file: row first, then bytes, then ingest.
 *
 * The row goes first because the `(owner_oxy_user_id, sha256)` unique
 * constraint IS the duplicate detector — a read-then-write leaves exactly the
 * window a double tap lands in — and losing that race before any bytes move
 * means no orphaned S3 object to clean up. If the upload to S3 then fails, the
 * row is removed again rather than being left pointing at a key that holds
 * nothing.
 *
 * The id is minted HERE rather than defaulted by the column, because the S3 key
 * is built from it and the object has to be addressable before the row exists
 * to name it.
 */
async function storeLockerUpload(
  params: StoreLockerParams,
): Promise<StoredLocker | DuplicateLocker> {
  const { ownerOxyUserId, metadata, overrides, format, filePath, fingerprint, report } = params;

  const uploadId = uuidv7();
  const now = new Date();
  const audioKey = getS3LockerAudioKey(ownerOxyUserId, uploadId, format);

  const coverArtColors = overrides.coverArt
    ? await getStoredImageColors(overrides.coverArt)
    : undefined;

  const values = {
    id: uploadId,
    ownerOxyUserId,

    // `??` for the tag (absent means absent), `||` for the filename (a file
    // called `.mp3` parses to an empty name, which is not a title).
    title:
      preferOverride(overrides.title, metadata.title) ??
      (path.parse(params.originalName).name.trim() || 'Untitled'),
    artistName: preferOverride(overrides.artistName, metadata.artistName),
    albumArtistName: metadata.albumArtistName,
    albumName: preferOverride(overrides.albumName, metadata.albumName),
    /**
     * Only a file that names a release belongs to one.
     *
     * `buildAlbumKey` is a pure join and answers `"||"` for a file with no tags
     * at all — a non-empty string, so a naive "has an album key" filter groups
     * every untagged upload in the locker into one phantom album. Absence of an
     * album name is absence of an album.
     */
    albumKey: preferOverride(overrides.albumName, metadata.albumName)
      ? buildAlbumKey({
          albumArtistName:
            metadata.albumArtistName ?? preferOverride(overrides.artistName, metadata.artistName),
          albumName: preferOverride(overrides.albumName, metadata.albumName),
          year: overrides.year ?? metadata.year,
        })
      : undefined,
    trackNumber: overrides.trackNumber ?? metadata.trackNumber,
    discNumber: overrides.discNumber ?? metadata.discNumber,
    year: overrides.year ?? metadata.year,
    // `genres` is NOT NULL with a `{}` default — so an absent tag list is an
    // empty array rather than a null the DTO would have to decide about.
    genres: overrides.genres?.length ? overrides.genres : metadata.genres,

    duration: metadata.technical.durationSec,
    codec: metadata.technical.codec,
    bitrateKbps: metadata.technical.bitrateKbps,
    sizeBytes: metadata.sizeBytes,

    sha256: metadata.sha256,
    fingerprint: fingerprint?.values,
    fingerprintDurationSec: fingerprint?.durationSec,

    coverArtId: overrides.coverArt,
    primaryColor: coverArtColors?.primaryColor,
    secondaryColor: coverArtColors?.secondaryColor,

    audioSourceKey: audioKey,
    audioSourceFormat: format,
    status: 'processing' as const,

    /**
     * The file's own tags, verbatim, flattened onto four columns.
     *
     * This is the audit record: months later a DMCA claim is answered by what the
     * file DECLARED at upload time, and nothing else preserves that — the
     * normalized fields above are a lossy view, and the source object may be
     * gone. All four are in `PROTECTED_COLUMNS_BY_TABLE`, so they are absent
     * from `UploadRow` entirely and no serializer can name one.
     */
    rawTagsJson: metadata.rawTags?.json,
    rawTagsTruncated: metadata.rawTags?.truncated,
    rawTagsOriginalByteLength: metadata.rawTags?.originalByteLength,

    resolvedArtistId: params.resolvedArtistId,

    playCount: 0,
    expiresAt: computeUploadExpiry({ createdAt: now }),
    // `ProvenanceReport` flattened; its `markers[]` is a child table written
    // inside the same transaction below.
    provenanceScore: report.score,
    provenanceVerdict: report.verdict,
  };

  let saved: UploadRow;
  try {
    /**
     * The row and its markers together: a screening report with no markers
     * behind it is a score nobody can explain, and an appeal quotes the marker
     * codes.
     */
    saved = await getDb().transaction(async (tx) => {
      const [row] = await tx
        .insert(userUploads)
        .values({ ...values, operatorOxyUserId: params.operatorOxyUserId })
        .returning(UPLOAD_COLUMNS);
      await setUploadProvenanceMarkers(tx, uploadId, report.markers);
      return row;
    });
  } catch (err) {
    /**
     * Losing the race on THIS owner's copy of THESE bytes is the duplicate
     * outcome. Matched by CONSTRAINT NAME rather than by a bare `23505`: a
     * collision on any other constraint is a bug, and recovering from it as
     * "you already have this file" would answer with somebody else's row or
     * silently drop the write.
     */
    if (!isUniqueViolation(err, 'user_uploads_owner_oxy_user_id_sha256_key')) throw err;
    // The row holding the SLOT, soft-deleted ones included — see that
    // function's doc comment for why this is deliberately not the same lookup
    // dedup tier 1 uses. The constraint is not partial on `deleted_at`, so a
    // filtered read would answer "nothing" to a collision that just happened.
    const existing = await findUploadHoldingHashSlot(ownerOxyUserId, metadata.sha256);
    if (!existing) throw err;
    return { duplicateUploadId: existing.id };
  }

  try {
    // Streamed from the temp file: the S3 client derives Content-Length from the
    // ReadStream's path, so a 200MB upload is never held in memory.
    await putSourceAudio(audioKey, fs.createReadStream(filePath), {
      contentType: `audio/${format}`,
      // A locker file is the person's private music.
      owner: { kind: 'account', oxyUserId: ownerOxyUserId },
    });
  } catch (err) {
    await deleteUploads([uploadId]).catch((cleanupErr: unknown) =>
      // A delete, so any failure here IS the database — but the branch stays,
      // because `err` on the else side would print a statement if this ever
      // grew a non-database step.
      isDriverError(cleanupErr)
        ? logger.error('[uploads] failed to roll back locker row after S3 failure', {
            uploadId,
            driver: describeDriverError(cleanupErr),
          })
        : logger.error('[uploads] failed to roll back locker row after S3 failure', {
            uploadId,
            err: cleanupErr,
          }),
    );
    throw err;
  }

  await enqueueUploadIngest(uploadId);

  return { stored: saved };
}

// ── The public gate ──────────────────────────────────────────────────────────

type PublicGateResult =
  | { allowed: true; artistId: string; artistName: string; requiresAttestation: boolean }
  | { allowed: false; status: number; outcome: UploadOutcome };

/**
 * Everything that has to be true before a file is published to the public
 * catalogue, in one place, used by both the direct upload and the promote path.
 *
 * The order is the order of increasing cost and decreasing certainty:
 * a placeholder artist name is refused without touching the database, then the
 * artist is resolved, then the contribution matrix decides, then screening, then
 * the attestation. None of it is re-derived here — the matrix is asked, never
 * reimplemented, and the denylist predicate is the shared one.
 */
async function screenPublicContribution(params: {
  uploaderOxyUserId: string;
  metadata: ExtractedMetadata;
  declaredArtistName?: string;
  fileName?: string;
  /** Relative path within a multi-file upload — tier 7 of artist resolution. */
  relativePath?: string;
  /**
   * A catalogue recording this audio matched acoustically WITHOUT being a dedup
   * hit — the copy is removed or unavailable. Tier 3 of artist resolution, and
   * the strongest provenance signal there is when the match is a takedown.
   */
  acoustic?: { artistId: string; artistName: string };
  attestation?: string;
  /**
   * Image asset id for the ARTIST's photo, supplied by the uploader. Consumed
   * only when the target profile has none — see the refusal below.
   */
  report: ScreeningReport;
  /**
   * What the fingerprint resolved to, when it resolved to anything.
   *
   * Consumed only to FILL what the file did not say. Its identifiers are strong
   * — they come from one MusicBrainz record rather than from a tagger — but a
   * value the file states is the uploader's own declaration and stays theirs.
   */
  identity?: AcousticIdentity;
  /**
   * The recording the uploader's own ISRC resolved to, once it was CHECKED
   * against the audio (see `verifyClaimedIsrc`). Tier 3, so it is consulted only
   * where the file's tag and the acoustic match both said nothing — and, like
   * the acoustic identity, only ever to fill a gap.
   */
  /**
   * The release facts a claimed or discovered code resolved to.
   *
   * `isrc` is OPTIONAL here while it is required on `IsrcRecording`, and that
   * difference is load-bearing: a claim can identify the ARTIST without
   * identifying this recording (same title and artist, different length), and
   * then the facts are usable while the code must never be written.
   */
  verifiedIsrc?: Omit<IsrcRecording, 'isrc'> & { isrc?: string };
}): Promise<PublicGateResult> {
  const { metadata, report, identity, verifiedIsrc } = params;

  const refuse = (
    status: number,
    code: UploadBlockedReason,
    message: string,
  ): PublicGateResult => ({
    allowed: false,
    status,
    outcome: { outcome: 'blocked', code, message, markers: report.markers },
  });

  /**
   * Screening first, before anything is written.
   *
   * A file that names its purchaser or its store is refused whoever is uploading
   * it and whatever the matrix would have said — `commercial` is reached by a
   * single blocking marker on its own, independently of the score. Running it
   * ahead of resolution is not just cheaper: `ensureContributedArtist` CREATES a
   * claimable profile, and a refused upload must not leave one behind.
   */
  if (report.verdict === 'commercial') {
    return refuse(
      403,
      'commercial_provenance',
      'This file looks like a commercial release, so it cannot be published to the ' +
        'public catalogue. You can still keep it in your private library.',
    );
  }

  /**
   * The artist id, resolved from the recording code when neither the tags nor
   * the acoustic match carried one — and this is what makes a licensed
   * photograph reachable at all.
   *
   * `enrichArtistProfile` is gated on this id and refuses any artist without
   * one, so before this the whole Wikidata/Commons chain was built and never
   * fired for a contributed artist: a stream ripper writes no
   * `MUSICBRAINZ_ARTISTID`, and the local MusicBrainz slice stores a credited
   * NAME rather than an id. The result was a catalogue of faceless profiles that
   * nothing would ever go back and fill.
   *
   * Best-effort by construction: a missing photograph degrades a profile, while
   * a failed lookup must never cost a publication. MusicBrainz is rate limited
   * to one request a second across all enrichment, so this can simply time out.
   */
  const recordingCode = metadata.isrc ?? identity?.isrc ?? verifiedIsrc?.isrc;
  let resolvedArtistMbid = metadata.musicbrainz.artistId ?? identity?.musicbrainzArtistId;
  if (!resolvedArtistMbid) {
    if (recordingCode) {
      try {
        /**
         * Raced against a short deadline, because this runs INSIDE the upload
         * request.
         *
         * The enrichment client allows 15s per request and serialises calls at
         * one per second, so an unraced lookup can hold a user's upload open for
         * fifteen seconds or more while MusicBrainz is slow — for a value that
         * only decides whether a photograph can be fetched later. The upload
         * must not pay that.
         *
         * Losing the race costs this upload its artist id, not the photograph:
         * every later contribution re-queues enrichment for the same profile, so
         * the id arrives the next time the lookup wins. The right long-term home
         * for this is the background job itself, which has no user waiting.
         */
        // Cleared when the lookup wins, matching the timeout helpers elsewhere in
        // the codebase: `unref` keeps a stray timer from holding the event loop,
        // but it still leaves one pending per upload until it fires.
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          resolvedArtistMbid = await Promise.race([
            findArtistMbidByIsrc(recordingCode),
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), ARTIST_MBID_LOOKUP_BUDGET_MS);
              timer.unref?.();
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      } catch (error: unknown) {
        logger.info('[uploads] could not resolve an artist id from the recording code', {
          message: getErrorMessage(error),
        });
      }
    }
  }

  const resolution = await resolveArtist({
    // Tier 1, from whichever tier of identification produced a code — the file's
    // own tag, the acoustic match, or the uploader's verified claim, in that
    // order of precedence.
    isrc: recordingCode,
    // Tier 4. The file's own `MUSICBRAINZ_ARTISTID` when it has one, otherwise
    // the artist the acoustic match named — and the NAME beside it, because that
    // tier deliberately refuses to stand on an identifier alone ("a name is
    // still needed to create anything"). Both halves come from the same
    // MusicBrainz record, so supplying them together is what makes the tier
    // reachable for a file that names nobody, which is the case it was written
    // for and could not previously serve.
    musicbrainzArtistId: resolvedArtistMbid,
    artistName:
      params.declaredArtistName ??
      metadata.artistName ??
      identity?.artistName ??
      verifiedIsrc?.artistName,
    albumArtistName: metadata.albumArtistName,
    // Tier 3. The one signal that can name an artist for a file carrying no
    // usable tags at all, which is exactly the case the chain exists for.
    fingerprintMatch: params.acoustic,
    fileName: params.fileName,
    relativePath: params.relativePath,
  });

  /**
   * Only `linkedArtistId` is an identity, and the resolver populates it at HIGH
   * confidence alone. Below that the chain has a NAME, not an artist, and the
   * name is taken to `ensureContributedArtist` — which finds the existing profile
   * for that name key if there is one (so a claimed artist reaches the matrix as
   * case B rather than gaining a duplicate stub beside them) and otherwise
   * creates the claimable stub that case C describes.
   *
   * `null` back from it means the name is a tagger's placeholder. That is its own
   * refusal, not "no artist": a `Various Artists` stub is how a catalog fills with
   * rubbish that no later write can merge away.
   */
  let artistId = resolution.confidence === 'high' ? resolution.linkedArtistId : undefined;

  if (!artistId) {
    const name =
      resolution.name ??
      params.declaredArtistName ??
      metadata.artistName ??
      identity?.artistName ??
      verifiedIsrc?.artistName;
    if (name) {
      const contributed = await ensureContributedArtist({
        name,
        /**
         * The MBID is what makes the new profile more than a name.
         * `ensureContributedArtist` queues background enrichment only for an
         * artist that has one — enrichment refuses the rest — so a stub created
         * without it stays a bare page nothing ever goes back to fill.
         */
        musicbrainzArtistId: resolvedArtistMbid,
        genres: metadata.genres,
      });
      if (!contributed) {
        return refuse(
          422,
          'artist_name_denylisted',
          `"${name}" is a placeholder rather than an artist, so this file cannot be ` +
            'published to the public catalogue. Set the real artist on the review ' +
            'screen, or keep the file in your private library.',
        );
      }
      artistId = contributed.id;
    }
  }

  if (artistId) {
    const [target] = await getDb()
      .select({
        claimedByOxyUserId: catalogEntities.claimedByOxyUserId,
        ownerOxyUserId: catalogEntities.ownerOxyUserId,
        musicbrainzArtistId: catalogEntities.externalMusicbrainzArtistId,
      })
      .from(catalogEntities)
      .where(eq(catalogEntities.id, artistId))
      .limit(1);

    /**
     * A profile the artist owns is never touched and never gated.
     *
     * Owned or claimed means they made it or took it over, and from then on the
     * photo is theirs to set, keep or leave empty. A contributor may neither
     * overwrite it nor be refused because of it.
     */
    const artistOwnsProfile = Boolean(target?.claimedByOxyUserId ?? target?.ownerOxyUserId);

    if (target && !artistOwnsProfile) {
      /**
       * Refresh on every contribution, rather than only when the profile is bare.
       *
       * New music is exactly when the upstream record is most likely to have
       * gained a photograph, and enrichment fills only what is still missing —
       * so re-queueing is an upsert, not an overwrite. Queued and never awaited:
       * the sources are rate limited to one request a second and an upload must
       * not wait behind them.
       */
      /**
       * PERSIST the id before queueing, or the job discards itself.
       *
       * `enrichArtistProfile` reads the MusicBrainz id off the STORED artist
       * document and returns early without one — so a resolved id held only in
       * this request enqueued work that was guaranteed to skip. Writing it also
       * means the next contribution to this artist short-circuits instead of
       * paying for the same lookup again.
       *
       * Only ever fills an absence: an id already on the profile is left alone.
       */
      const storedMbid = target.musicbrainzArtistId;
      if (!storedMbid && resolvedArtistMbid) {
        await getDb()
          .update(catalogEntities)
          .set({ externalMusicbrainzArtistId: resolvedArtistMbid })
          .where(eq(catalogEntities.id, artistId));
      }
      if (storedMbid ?? resolvedArtistMbid) void enqueueArtistEnrichment(artistId);
    }
  }

  const decision = await evaluatePublicContribution({
    uploaderOxyUserId: params.uploaderOxyUserId,
    artistId,
  });

  if (!decision.allowed) {
    // `decision.code` IS the wire code: the policy service and the shared contract
    // share one vocabulary, so a code compliance adds without adding it to
    // `uploadBlockedReasonSchema` fails to compile right here rather than
    // reaching a client as something it cannot switch on.
    return refuse(decision.status, decision.code, decision.message);
  }

  if (decision.requiresAttestation && !params.attestation?.trim()) {
    return refuse(
      422,
      'attestation_required',
      'Publishing a recording under an artist you do not own requires you to confirm ' +
        'that you have the right to distribute it.',
    );
  }

  const [artist] = await getDb()
    .select({ name: catalogEntities.name })
    .from(catalogEntities)
    .where(eq(catalogEntities.id, decision.artistId))
    .limit(1);
  if (!artist) {
    return refuse(404, 'artist_not_found', 'That artist profile does not exist.');
  }

  return {
    allowed: true,
    artistId: decision.artistId,
    artistName: artist.name,
    requiresAttestation: decision.requiresAttestation,
  };
}

// ── Publication to the public catalogue ──────────────────────────────────────

interface PublishParams {
  uploaderOxyUserId: string;
  artistId: string;
  artistName: string;
  requiresAttestation: boolean;
  attestation?: string;
  metadata: ExtractedMetadata;
  overrides: StoreLockerParams['overrides'] & { isExplicit?: boolean };
  format: AudioFormat;
  /** Local path to the audio bytes; may be a temp copy staged from the locker. */
  filePath: string;
  /**
   * The acoustic fingerprint, when one could be computed.
   *
   * Published alongside the track so the dedup chain and the copyright purge can
   * find this recording acoustically later — see the note on the write itself.
   */
  fingerprint?: Fingerprint;
  report: ScreeningReport;
  /**
   * The recording the fingerprint resolved to, when it resolved to one. Fills
   * the identifiers the file itself did not carry — never replaces them.
   */
  identity?: AcousticIdentity;
  /**
   * The recording the uploader's VERIFIED ISRC resolved to. Same gap-filling
   * rule, one tier lower: it supplies the release facts (title, date, track
   * count) for a file whose tags carry none, and never overwrites one that does.
   */
  /**
   * The release facts a claimed or discovered code resolved to.
   *
   * `isrc` is OPTIONAL here while it is required on `IsrcRecording`, and that
   * difference is load-bearing: a claim can identify the ARTIST without
   * identifying this recording (same title and artist, different length), and
   * then the facts are usable while the code must never be written.
   */
  verifiedIsrc?: Omit<IsrcRecording, 'isrc'> & { isrc?: string };
  ip?: string;
  userAgent?: string;
}

/**
 * The release container a contributed track belongs to, when one can be
 * justified — otherwise nothing, and the track hangs loose under the artist.
 *
 * Three outcomes, and the middle one is the interesting one:
 *
 *  - HIGH confidence (a UPC or a MusicBrainz release id resolved to an existing
 *    album) → link to it. Only `linkedAlbumId` is an identity; the resolver
 *    populates it at high confidence alone.
 *  - MEDIUM confidence (`matchedAlbumId` — the album key matched a title under
 *    this artist, but nothing identifies the RELEASE) → link to nothing and
 *    create nothing. Linking would attach a track to a release on the strength
 *    of a normalised string, and creating would put a near-duplicate container
 *    beside the one we just found. A loose track is recoverable; either of those
 *    is a catalog edit nobody can see to undo.
 *  - Nothing similar exists → create the container.
 *
 * `ensureContributedAlbum` returns null when the release has no cover art or no
 * date, and that refusal is deliberate — `Album.coverArt` and `releaseDate` are
 * required columns, and the only ways to fill them from a file that does not
 * supply them are inventing a placeholder image and inventing a date. Both are
 * irreversible lies in a shared catalog, so the tracks stay loose instead.
 */
async function resolveContributedAlbum(
  params: PublishParams,
): Promise<{ id: string; title: string } | undefined> {
  const { metadata, overrides, identity, verifiedIsrc } = params;

  // The release the file names, or — for a file that names none — the one the
  // verified ISRC resolved to. A recovered title only ever fills an absence.
  /**
   * A placeholder is an ABSENCE, not a declaration — and that distinction
   * decides two things at once.
   *
   * `provenanceSignals` already reads `Unknown Album` as evidence that a ripper
   * had no release to name, while this function was accepting the same string
   * as a title: the two halves of the pipeline disagreed about what it meant.
   * Believing it created a catalog `Album` document literally called "Unknown
   * Album" that every later file carrying the same placeholder then JOINED,
   * gathering unrelated recordings by unrelated artists into one release.
   *
   * Treating it as absent rather than merely rejecting it is what lets the
   * release title a verified ISRC recovered fill the hole — the file that has a
   * placeholder is exactly the file whose real release we had to look up. And
   * where nothing fills it, no album is created and the track hangs under the
   * artist, which is the right shape for a recording whose release is unknown.
   */
  const declared = preferOverride(overrides.albumName, metadata.albumName);
  const albumName =
    declared && !isDenylistedAlbumName(declared) ? declared : verifiedIsrc?.albumName;
  if (!albumName || isDenylistedAlbumName(albumName)) return undefined;

  const resolutionInput = {
    albumName,
    albumArtistName: metadata.albumArtistName ?? params.artistName,
    artistId: params.artistId,
    year: overrides.year ?? metadata.year,
    upc: metadata.upc,
    musicbrainzReleaseId: metadata.musicbrainz.releaseId ?? identity?.releaseMbid,
    /**
     * The release's own track count. Recovering it matters for what it
     * prevents: `classifyAlbumType` reads "under thirty minutes" as EP-shaped,
     * so a release that cannot state how many tracks it has has already been
     * mis-typed once.
     */
    totalTracks: metadata.totalTracks ?? verifiedIsrc?.totalTracks,
    /**
     * Deliberately absent.
     *
     * `totalDurationSec` means the running time of the whole RELEASE, which a
     * single-file upload does not know — it only knows this one track. Passing
     * the track's duration classified a 12-track album as an `ep`, because the
     * classifier reads "under thirty minutes" as EP-shaped. Only a grouped
     * multi-file upload can answer this, and until one exists the honest answer
     * is nothing.
     */
    compilation: metadata.compilation,
  };

  const resolution = await resolveAlbum(resolutionInput);

  if (resolution.confidence === 'high' && resolution.linkedAlbumId) {
    return { id: resolution.linkedAlbumId, title: resolution.title ?? albumName };
  }

  if (resolution.matchedAlbumId) return undefined;

  /**
   * The date is taken from the tag at whatever granularity the tag stated — a
   * file declaring only `2019` yields `2019`, not `2019-01-01`. Widening a year
   * into a day would be inventing a fact the file never carried, which is the
   * same class of mistake as inventing the cover.
   */
  const releaseDate =
    metadata.releaseDate ??
    (resolutionInput.year !== undefined ? String(resolutionInput.year) : undefined) ??
    verifiedIsrc?.releaseDate;

  const created = await ensureContributedAlbum({
    title: albumName,
    artistId: params.artistId,
    artistName: params.artistName,
    coverArt: overrides.coverArt,
    releaseDate,
    type: classifyAlbumType(resolutionInput),
    totalTracks: resolutionInput.totalTracks,
    genres: overrides.genres?.length ? overrides.genres : metadata.genres,
    upc: metadata.upc,
    musicbrainzReleaseId: metadata.musicbrainz.releaseId ?? identity?.releaseMbid,
    /**
     * The release-GROUP id, which is the fallback Cover Art Archive lookup.
     *
     * Not redundant with `musicbrainzReleaseId`: CAA publishes plenty of artwork
     * only at release-group level. Without this the fallback cannot fire, and
     * because `Album.coverArt` is a required column, an album whose only artwork
     * lives there is not merely uncovered — it is never created at all, and the
     * tracks stay loose under the artist.
     */
    musicbrainzReleaseGroupId: metadata.musicbrainz.releaseGroupId ?? identity?.releaseGroupMbid,
    label: metadata.label,
    copyright: metadata.copyright,
    isExplicit: overrides.isExplicit ?? metadata.isExplicit,
  });

  if (!created) {
    logger.info('[uploads] contributed track left loose — no album could be justified', {
      albumName,
      artistId: params.artistId,
      hasCoverArt: Boolean(overrides.coverArt),
      hasReleaseDate: Boolean(releaseDate),
    });
    return undefined;
  }

  return { id: created.id, title: created.title };
}

/**
 * Create the catalogue `Track`, record the attestation, hand it to ingest.
 *
 * Fields are assigned one by one from validated values; `req.body` is never
 * spread and never reaches a model constructor, so a caller cannot set
 * `artistId`, `source`, `popularity` or any takedown field through this path.
 * `artistId` in particular comes from the contribution matrix's decision, not
 * from the request.
 */
async function publishContribution(params: PublishParams): Promise<string> {
  const { metadata, overrides, format } = params;

  /**
   * The file's ISRC, the one its fingerprint resolved to, or the one the
   * uploader supplied and this pipeline then VERIFIED against the audio — in
   * that order of precedence.
   *
   * Persisting the recovered identifier is the point of recovering it: it is
   * what `matchCatalog` tier 2 dedups on and what `resolveArtist` tier 1 reads,
   * so a track published without it would meet the next upload of the same
   * recording as a fresh unidentifiable file.
   */
  const isrc = metadata.isrc ?? params.identity?.isrc ?? params.verifiedIsrc?.isrc;

  const trackId = uuidv7();
  const coverArtColors = overrides.coverArt
    ? await getStoredImageColors(overrides.coverArt)
    : undefined;

  const album = await resolveContributedAlbum(params);
  const taggedAlbumName = preferOverride(overrides.albumName, metadata.albumName);

  const audioSourceUrl = `/api/audio/${trackId}`;
  const isExplicit = overrides.isExplicit ?? metadata.isExplicit ?? false;

  const trackGenres = overrides.genres?.length
    ? overrides.genres
    : metadata.genres.length
      ? metadata.genres
      : (params.verifiedIsrc?.genres ?? []);

  const trackValues = {
    id: trackId,
    title: preferOverride(overrides.title, metadata.title) ?? 'Untitled',
    artistId: params.artistId,
    artistName: params.artistName,
    albumId: album?.id,
    /**
     * The free-text fallback runs through the same placeholder check as the
     * album row, or refusing to CREATE an "Unknown Album" release would still
     * leave every track captioned with the placeholder — the pollution moved
     * rather than stopped.
     */
    albumName:
      album?.title ??
      (taggedAlbumName && !isDenylistedAlbumName(taggedAlbumName) ? taggedAlbumName : undefined),
    duration: metadata.technical.durationSec,
    trackNumber: overrides.trackNumber ?? metadata.trackNumber,
    discNumber: overrides.discNumber ?? metadata.discNumber,
    audioSourceUrl,
    audioSourceFormat: format,
    audioSourceBitrate: metadata.technical.bitrateKbps,
    audioSourceDuration: metadata.technical.durationSec,
    coverArtId: overrides.coverArt,
    primaryColor: coverArtColors?.primaryColor,
    secondaryColor: coverArtColors?.secondaryColor,
    /**
     * The file's genres, or — for a file that states none — the release's.
     *
     * Gap-filling only, in the same direction as every other recovered fact.
     * It matters more than it looks: `/browse` is built entirely from the
     * genres of the catalogue's tracks, so a file with no genre tag
     * contributes nothing to it and a catalogue of such files renders an
     * empty browse screen however much music it holds.
     */
    metadataGenre: trackGenres,
    /** The one value `/browse` and the genre radio read: see `primaryTrackGenre`. */
    genre: primaryTrackGenre(trackGenres),
    metadataBpm: metadata.bpm,
    metadataKey: metadata.key,
    metadataExplicit: isExplicit,
    metadataLanguage: metadata.language,
    metadataCopyright: metadata.copyright,
    metadataPublisher: metadata.publisher,
    isExplicit,
    isAvailable: true,
    playCount: 0,
    popularity: 0,
    source: 'upload' as const,
    status: 'processing' as const,
    externalIsrc: isrc ? isrc.toUpperCase() : undefined,
    /**
     * The content hash travels with the track, and without this line the whole
     * first tier of dedup is dead.
     *
     * `matchCatalog` tier 1 answers "these exact bytes are already in the
     * catalogue" by reading `tracks.sha256` — the cheapest and most certain tier
     * there is. Nothing else in the codebase writes that column, so until this
     * upload path filled it, every re-upload of a track Syra already hosts fell
     * through to fingerprinting and fuzzy matching, and a file with stripped tags
     * matched nothing at all.
     */
    sha256: metadata.sha256,
  };

  /**
   * The album id MUST match what the track is saved with.
   *
   * `getS3AudioKey` puts the object under `audio/{artist}/{album}/{track}` when
   * an album is known and `audio/{artist}/{track}` when it is not — so the id
   * passed here does not merely tag the object, it decides the key. Ingest
   * re-derives that key from the PERSISTED track, so passing `undefined` while
   * saving `album?.id` wrote the audio to one path and read it from another:
   * every contribution that resolved an album ingested to `NoSuchKey`, left no
   * HLS behind, and surfaced to the listener as a track that lists fine and
   * plays "no supported source was found". Contributions with no album resolved
   * kept working, which is what made it look like metadata rather than storage.
   */
  const audioSourceKey = await uploadTrackAudio(
    {
      id: trackId,
      artistId: params.artistId,
      albumId: album?.id,
      title: trackValues.title,
      audioSource: {
        url: audioSourceUrl,
        format,
        bitrate: metadata.technical.bitrateKbps,
        duration: metadata.technical.durationSec,
      },
    },
    fs.createReadStream(params.filePath),
    // The contributor's own file, published to the catalogue under their
    // attestation: theirs once audio moves to Oxy Files.
    { kind: 'account', oxyUserId: params.uploaderOxyUserId },
  );

  /**
   * The track, its attestation and both counters in ONE transaction.
   *
   * As separate writes, every gap between them would be a state somebody has to
   * reason about: a published recording whose signature never landed is a
   * contribution with no evidence behind it — the one thing the attestation
   * exists to prevent — and a failed counter update would leave the artist's
   * `stats.tracks` under-counting a catalogue that already had the track in it.
   *
   * The acoustic index and the ingest enqueue stay OUTSIDE, deliberately: both
   * are best-effort work about a track that is already published, and rolling
   * the publication back because a fingerprint write failed would lose a track
   * the uploader was told was accepted.
   */
  /**
   * Featured artists become REAL entities before the transaction opens.
   *
   * `ensureContributedArtist` is idempotent by name key — it returns the
   * existing row when there is one — so doing this outside the transaction
   * cannot double-create, and doing it INSIDE would hold the track's write open
   * across however many inserts the credit needs.
   *
   * Only the acoustic match feeds this. Its artists arrive separated and
   * identified; a file tag cannot be split into them, because a comma is not
   * evidence and `Earth, Wind & Fire` is one artist.
   */
  const principalNameKey = normalizeNameKey(params.artistName);
  const featured: Array<{ artist: AcoustidArtist; catalogEntityId?: string }> = [];
  for (const artist of params.identity?.artists ?? []) {
    if (normalizeNameKey(artist.name) === principalNameKey) continue;
    const entity = await ensureContributedArtist({ name: artist.name });
    featured.push({ artist, ...(entity ? { catalogEntityId: entity.id } : {}) });
  }

  const creditRows = buildTrackCredits({
    featured,
    tagged: metadata.credits,
    principalNameKey,
  });

  await getDb().transaction(async (tx) => {
    // The key the original was WRITTEN to: the artist or album can change later.
    await tx.insert(tracks).values({ ...trackValues, audioSourceKey });

    // In the SAME transaction as the track: a published recording whose credits
    // never landed misattributes it, and the gap is exactly the kind this
    // transaction already exists to close.
    if (creditRows.length > 0) {
      await tx.insert(trackCredits).values(creditRows.map((row) => ({ ...row, trackId })));
    }

    if (params.requiresAttestation && params.attestation) {
      // The screening result that was current at signing time is part of the
      // record: an attestation with no evidence of what it was signed against
      // proves nothing, and proving something is the only reason it exists.
      await recordAttestation(tx, {
        trackId,
        uploaderOxyUserId: params.uploaderOxyUserId,
        statement: params.attestation,
        acceptedAt: new Date(),
        ip: params.ip,
        userAgent: params.userAgent,
        provenanceReportScore: params.report.score,
        provenanceReportVerdict: params.report.verdict,
        provenanceMarkers: params.report.markers,
        /**
         * What the file itself declared, kept beside the signature.
         *
         * An attestation says "I may distribute this"; the raw tags say what
         * the uploader was looking at when they said it. A claim months later
         * is answered from the pair — the statement alone proves only that a
         * box was ticked, and the source object may be long deleted by then.
         */
        rawTags: params.metadata.rawTags,
      });
    }

    await tx
      .update(catalogEntities)
      .set({ statsTracks: sql`${catalogEntities.statsTracks} + 1` })
      .where(eq(catalogEntities.id, params.artistId));

    /**
     * `totalDuration` accumulates; `totalTracks` does NOT.
     *
     * They are different kinds of fact. `totalDuration` is how much audio of
     * this release Syra actually hosts, so every track added to it adds to
     * that. `totalTracks` is the release's own track count, taken from the
     * right-hand side of `TRCK` (`3/12`) — a property of the record, not of how
     * much of it we happen to have. Incrementing it made a 12-track album
     * report 13 after one upload, and would have kept climbing with every
     * contribution.
     */
    if (album) {
      await tx
        .update(albums)
        .set({ totalDuration: sql`${albums.totalDuration} + ${metadata.technical.durationSec}` })
        .where(eq(albums.id, album.id));
    }
  });

  /**
   * Index the recording acoustically.
   *
   * `track_fingerprints` is READ by `matchCatalog` tier 3 and by the third leg
   * of compliance's takedown purge, and before this write nothing in the
   * codebase created a row — so both were querying a permanently empty table.
   * That is the difference between a purge that catches a re-encode of a
   * taken-down recording and one that only catches byte-identical copies.
   *
   * Best-effort: a missing acoustic index degrades matching, while failing the
   * publication would lose a track the uploader was told was accepted.
   */
  if (params.fingerprint) {
    await indexTrackAcoustically(trackId, params.fingerprint).catch((err: unknown) =>
      // The bound parameters here are thousands of raw Chromaprint integers —
      // the acoustic index `schema/creators.ts` protects as a column, arriving
      // in a log by the back door.
      isDriverError(err)
        ? logger.error('[uploads] failed to index the published track acoustically', {
            trackId,
            driver: describeDriverError(err),
          })
        : logger.error('[uploads] failed to index the published track acoustically', {
            trackId,
            message: getErrorMessage(err),
          }),
    );
  }

  await enqueueIngest(trackId);

  return trackId;
}

// ── POST /api/uploads ────────────────────────────────────────────────────────

/**
 * The one path a listener's file enters Syra by.
 *
 * Wrapped in multer's callback rather than used as middleware so the temp file
 * has exactly one owner: every exit below — rejection, throw, success — passes
 * through the same `finally`.
 */
export const createUpload = (req: AuthRequest, res: Response, _next: NextFunction): void => {
  lockerUpload(req, res, async (err: unknown) => {
    if (err) {
      logger.warn('[uploads] multipart parse failed', { message: getErrorMessage(err) });
      res.status(400).json({ error: 'Upload error', message: getErrorMessage(err) });
      return;
    }

    // Owns every copy of the audio — the multipart temp file, a staged copy, the
    // incoming object — and removes them in the one `finally` below.
    const intake = audioIntake(req, 'locker');

    try {
      if (!isPostgresConnected()) {
        res.status(503).json({ error: 'Database not available' });
        return;
      }

      const userId = getRequiredOxyUserId(req);

      const received = await intake.receive({ kind: 'account', oxyUserId: userId });
      if (received.kind === 'missing') {
        res.status(400).json({ error: 'Missing file', message: 'An audio file is required' });
        return;
      }
      if (received.kind === 'refused') {
        res.status(received.refusal.status).json(received.refusal.body);
        return;
      }
      const audio = received.audio;

      const rawBody: Record<string, unknown> = req.body ?? {};
      const parsed = uploadTrackRequestSchema.safeParse(normalizeMultipartFields(rawBody));
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid request body', details: parsed.error.issues });
        return;
      }
      const request = parsed.data;

      if (request.coverArt && !isLiveEntityId(request.coverArt)) {
        res.status(400).json({
          error: 'Invalid coverArt',
          message: 'coverArt must be an image id. Upload the image first via /api/images/upload.',
        });
        return;
      }

      // Checked against the allowlist on the way in, whichever way it came.
      const format = audio.format;
      // Staged only now, once the request itself is known to be valid: for a
      // direct upload this is the one download of the file.
      const filePath = await audio.localPath();

      // 1. Read the file. ffprobe is the authority for duration and bitrate, so a
      //    file it cannot demux is refused here rather than stored and left
      //    describing itself with numbers nothing measured.
      let metadata: ExtractedMetadata;
      try {
        metadata = await extractMetadata(filePath);
      } catch (extractError: unknown) {
        logger.warn('[uploads] could not read uploaded audio', {
          message: getErrorMessage(extractError),
        });
        res.status(400).json({
          error: 'Unreadable audio',
          message: 'The audio file could not be read. Please upload a valid audio file.',
        });
        return;
      }

      // 2. Acoustic fingerprint. A missing `fpcalc` is a degraded environment, not
      //    a bad file: screening continues without the acoustic signal. A fpcalc
      //    that RAN and rejected the file is a file problem and is refused.
      // A missing fingerprint NEVER rejects the upload, whatever the cause.
      // `ffprobe` has already established that this is decodable audio and given
      // us its real duration and codec, so `fpcalc` failing is not evidence the
      // file is bad — it means Chromaprint could not derive a fingerprint from
      // it. `ERROR: Empty fingerprint` on a very short or near-silent clip is the
      // common case. Rejecting here also made the outcome depend on WHY the
      // signal is absent: a missing binary (`unavailable`) let the upload
      // through while an unfingerprintable file did not, which is incoherent —
      // both end in the same place, an upload screened without an acoustic
      // signal. The consequences are bounded and already handled downstream:
      // dedup tier 3 and the foreign-artist marker simply do not contribute.
      const fingerprintResult = await fingerprintFile(filePath);
      if (fingerprintResult.status !== 'ok') {
        logger.warn('[uploads] acoustic screening skipped', {
          status: fingerprintResult.status,
          reason: fingerprintResult.reason,
        });
      }
      const fingerprint: Fingerprint | undefined =
        fingerprintResult.status === 'ok'
          ? { values: fingerprintResult.values, durationSec: fingerprintResult.durationSec }
          : undefined;

      // 3. Dedup, before a single byte is stored.
      const match = await matchCatalog(
        {
          sha256: metadata.sha256,
          durationSec: metadata.technical.durationSec,
          title: preferOverride(request.title, metadata.title),
          artistName: preferOverride(request.artistName, metadata.artistName),
          isrc: metadata.isrc,
          fingerprint: fingerprint?.values,
        },
        userId,
      );

      if (match.kind === 'track') {
        // The best possible outcome: the recording is already in the catalogue, so
        // nothing is transferred and nothing new is distributed. The client adds
        // the existing track to the library.
        const outcome: UploadOutcome = { outcome: 'matched', trackId: match.trackId };
        res.status(200).json(outcome);
        return;
      }

      if (match.kind === 'upload') {
        if (await resumeLockerCopy(req, match.uploadId)) await enqueueUploadIngest(match.uploadId);
        const outcome: UploadOutcome = { outcome: 'duplicate', uploadId: match.uploadId };
        res.status(200).json(outcome);
        return;
      }

      /**
       * 4. Screen — with the acoustic evidence the matcher already found.
       *
       * `nearestFingerprint` is a catalogue recording this audio matches but that
       * did NOT become a dedup hit, because the copy is removed or unavailable.
       * That is the case the HIGH-weight `fingerprint.other-artist` marker exists
       * for, and it is where the signal matters most: a match against a recording
       * Syra has already judged infringing. Passing nothing here left the whole
       * marker unreachable in production.
       */
      const acousticNeighbour = match.nearestFingerprint;

      /**
       * What the AUDIO says this recording is, before anything is decided.
       *
       * Placed here, ahead of screening and therefore ahead of every gate below,
       * because it changes both answers a gate can give. A file carrying no ISRC
       * gets one resolved instead of being refused for not having one; a file
       * that resolves to a commercially released recording is refused however
       * clean its tags look. The same lookup does both — which is the reason it
       * is safe to run at all, since it identifies rips as readily as it rescues
       * legitimate uploads.
       */
      const identity =
        request.destination === 'public' ? await identifyForPublication(fingerprint) : undefined;

      const { report } = await collectProvenanceSignals(metadata, {
        ...(acousticNeighbour && {
          foreignFingerprintMatch: {
            trackId: acousticNeighbour.trackId,
            artistName: acousticNeighbour.artistName,
            bitErrorRate: acousticNeighbour.bitErrorRate,
          },
        }),
        ...acousticEvidence(identity),
      });

      /**
       * The file's own embedded front cover, when the uploader did not name an
       * image of their own.
       *
       * Stored for the locker whatever its size — it is the owner's file and
       * their artwork — but only PROMOTED to catalogue cover art above the
       * minimum, which is what `catalogEligible` records. Uploading it here also
       * makes album creation possible at all: `ensureContributedAlbum` refuses to
       * invent a placeholder, so a release with no artwork gets no container.
       */
      const embeddedCover = request.coverArt
        ? undefined
        : await storeEmbeddedCoverArt(metadata, userId, operatorOf(req));

      const overrides = {
        title: request.title,
        artistName: request.artistName,
        albumName: request.albumName,
        trackNumber: request.trackNumber,
        discNumber: request.discNumber,
        year: request.year,
        genres: request.genres,
        coverArt: request.coverArt ?? embeddedCover?.imageId,
      };

      // 5a. Private destination — an unresolved artist is fine here, by design.
      if (request.destination === 'private') {
        // Read-only resolution: it groups and labels the file in the owner's
        // library. `ensureContributedArtist` is deliberately NOT called on this
        // path — a private upload must never seed the public catalog with an
        // artist row, which is exactly what creating a stub for every locker file
        // would do.
        const resolution = await resolveArtist({
          isrc: metadata.isrc,
          musicbrainzArtistId: metadata.musicbrainz.artistId,
          artistName: preferOverride(request.artistName, metadata.artistName),
          albumArtistName: metadata.albumArtistName,
          fingerprintMatch: acousticNeighbour && {
            artistId: acousticNeighbour.artistId,
            artistName: acousticNeighbour.artistName,
          },
          fileName: audio.originalName,
          relativePath: audio.originalName.includes('/') ? audio.originalName : undefined,
        });

        const result = await storeLockerUpload({
          ownerOxyUserId: userId,
          operatorOxyUserId: operatorOf(req),
          metadata,
          overrides,
          format,
          filePath,
          originalName: audio.originalName,
          fingerprint,
          report,
          resolvedArtistId:
            resolution.confidence === 'high' ? resolution.linkedArtistId : undefined,
        });

        if ('duplicateUploadId' in result) {
          if (await resumeLockerCopy(req, result.duplicateUploadId))
            await enqueueUploadIngest(result.duplicateUploadId);
          const outcome: UploadOutcome = {
            outcome: 'duplicate',
            uploadId: result.duplicateUploadId,
          };
          res.status(200).json(outcome);
          return;
        }

        const outcome: UploadOutcome = {
          outcome: 'stored',
          upload: toUploadTrackDto(
            result.stored,
            await loadImageVariants(uploadImageIds(result.stored)),
          ),
        };
        res.status(201).json(outcome);
        return;
      }

      /**
       * 5b. Public destination.
       *
       * Cover art is checked FIRST, before the contribution matrix, and the
       * order is load-bearing: `screenPublicContribution` creates a claimable
       * artist stub for an unknown name, so refusing after it would leave an
       * orphan artist row behind for a track that never published — a slow leak
       * of junk into the catalogue that nothing would ever clean up.
       *
       * "Has a cover" is not enough; it has to be one the catalogue can show.
       * An embedded thumbnail below `MIN_CATALOG_COVER_ART_PX` is stored and
       * displayed in the owner's own library, but promoting it to a catalogue
       * page is exactly what that minimum exists to prevent. A user-supplied
       * image comes through the picker and is accepted as-is.
       */
      /**
       * The catalogue takes a RECORDING, and an ISRC is what says which one.
       * Without it the artist can only be matched on a name, which fails both
       * ways: `C. Giró` and `Carlota Giró` become two profiles for one person,
       * while two different artists sharing a name are forced into one by the
       * unique name key. With it, the recording resolves in MusicBrainz to a
       * specific artist with an ISNI, and the photo and credits follow.
       *
       * Checked before the artwork rule and before the contribution matrix, so
       * a file that can never be attributed is refused before any work is done
       * and before any artist stub exists.
       *
       * Creators publishing their OWN music are unaffected: they upload through
       * the studio, where they already own the artist profile.
       */
      /**
       * The file's own ISRC, or the one the fingerprint resolved to.
       *
       * The gap-filling direction the whole pipeline uses: what the file
       * declares always wins, and a recovered value only ever fills an absence.
       * A file that declares an ISRC and resolves to a different recording is
       * NOT reconciled here — that disagreement is evidence, and the markers
       * carry it.
       */
      const identifiedIsrc = metadata.isrc?.trim() || identity?.isrc;

      /**
       * Tier 3, and it runs ONLY where the two tiers above found nothing and
       * the file is not already refused as a commercial release.
       *
       * The `commercial` guard is the same precedence the gates below follow:
       * telling somebody their ISRC does not match, when the real finding is
       * that the file names its purchaser, sends them to fix the wrong thing —
       * and it would spend a network request on an upload that is about to be
       * refused anyway.
       */
      const claim =
        report.verdict === 'commercial'
          ? { accepted: true as const, recording: undefined }
          : await verifyClaimedIsrc({
              claimed: request.isrc,
              identified: identifiedIsrc,
              metadata,
              report,
            });

      if (!claim.accepted) {
        res.status(claim.status).json(claim.outcome);
        return;
      }

      /**
       * Tier 4: search for the recording by what the file already says.
       *
       * Runs last and only on total absence, so it never overrides a code the
       * file declares, one AcoustID resolved, or one the uploader typed. Its
       * whole population is the file that tiers 1–3 miss together — a real
       * release, tagged with title and artist, with no `TSRC`, never
       * fingerprinted, uploaded by somebody who has no way to know a twelve-
       * character code. That file was being refused for carrying no identifier
       * when its identifier was a search away.
       *
       * `discovered` is held separately from `identifiedIsrc` rather than
       * folded into it, because a code Syra went and found is not a code the
       * file declared: the enrichment below reads the recording it resolved to,
       * and the distinction is what keeps a discovered value from being treated
       * as the file's own declaration.
       */
      const discovered =
        report.verdict !== 'commercial' && !identifiedIsrc && !claim.recording
          ? await discoverIsrc({
              durationSec: metadata.technical.durationSec,
              title: metadata.title,
              artistName: metadata.artistName,
              albumArtistName: metadata.albumArtistName,
            })
          : undefined;

      if (discovered?.status === 'unavailable') {
        // Not a negative result: nothing could be asked. Logged rather than
        // surfaced, because the gate below still decides the outcome and the
        // uploader can supply the code themselves either way.
        logger.warn('[uploads] ISRC discovery unavailable', { reason: discovered.reason });
      }

      const discoveredRecording = discovered?.status === 'found' ? discovered.recording : undefined;
      /**
       * Discovery agreed on title AND artist but not on length.
       *
       * WHO made this is established; WHICH recording it is is not, so no code
       * is written — the same split the typed-claim path makes, applied to the
       * automatic one so two files from one album cannot go different ways.
       */
      const discoveryAttributed = discovered?.status === 'attributed';
      /**
       * The release facts to fill gaps with, carrying a code ONLY where one was
       * actually established for this audio. Stripping it here rather than at
       * each reader is deliberate: `publishContribution` reads
       * `verifiedIsrc?.isrc` straight into `Track.externalIds`, so a reader that
       * forgot the distinction would persist the very assertion this avoids.
       */
      const claimRecording =
        claim.identifiesRecording === false && claim.recording
          ? { ...claim.recording, isrc: undefined }
          : claim.recording;
      const verifiedRecording = claimRecording ?? discoveredRecording;
      /**
       * A claim that identified only the ARTIST contributes no code here.
       *
       * `identifiesRecording: false` means the claimed code resolves to a
       * recording of a different length, so writing it would assert that this
       * audio IS that recording. Its facts still travel — see `verifiedIsrc`
       * below — but the identifier does not.
       */
      const claimedIsrc = claim.identifiesRecording === false ? undefined : claim.recording?.isrc;
      const resolvedIsrc = identifiedIsrc || claimedIsrc || discoveredRecording?.isrc;

      /**
       * The requirement is ATTRIBUTION, and a code is how it is normally met —
       * not the requirement itself.
       *
       * A claim that resolved to a registered recording whose title and artist
       * both agree with the file has met it: the artist is corroborated twice
       * against a real release, which is the danger this gate exists for. Only
       * the recording-level identity is unproven, and that is why no code is
       * written. Demanding one anyway would refuse the upload for the exact
       * reason it had already answered.
       */
      const attributionEstablished =
        Boolean(resolvedIsrc) || claim.identifiesRecording === false || discoveryAttributed;

      if (report.verdict !== 'commercial' && !attributionEstablished) {
        res.status(422).json({
          outcome: 'blocked',
          code: 'isrc_required',
          message:
            'This file carries no ISRC, the international code that identifies a ' +
            'recording. The public catalogue needs one to attribute the track to the ' +
            'right artist. Keep the file in your private library instead.',
          markers: report.markers,
        });
        return;
      }

      const hasCatalogCover = request.coverArt ? true : embeddedCover?.catalogEligible === true;
      /**
       * Two refusals outrank this one and must keep their own codes, because
       * telling someone to attach artwork when the real problem is "this is a
       * purchased commercial recording" or "this file says who nobody" sends
       * them to fix the wrong thing:
       *
       * - a `commercial` verdict is the more serious finding, and
       * - no artist at all is more fundamental — there is nobody to attribute
       *   the work to.
       *
       * Neither case reaches stub creation either: `ensureContributedArtist`
       * needs a name, so a nameless file leaks nothing by being refused later.
       * The leak this ordering exists to prevent is the narrow one — a
       * resolvable artist plus no cover, where the stub would be created and
       * then stranded.
       */
      const wouldResolveArtist = Boolean(request.artistName?.trim() || metadata.artistName?.trim());
      if (report.verdict !== 'commercial' && wouldResolveArtist && !hasCatalogCover) {
        res.status(422).json({
          outcome: 'blocked',
          code: 'cover_art_required',
          message: embeddedCover
            ? 'This file’s artwork is too small to publish. Attach a larger image, or keep the file in your private library instead.'
            : 'This file has no artwork, and the catalogue needs one. Attach an image, or keep the file in your private library instead.',
          markers: report.markers,
        });
        return;
      }

      const gate = await screenPublicContribution({
        uploaderOxyUserId: userId,
        metadata,
        declaredArtistName: request.artistName,
        fileName: audio.originalName,
        // A directory-picker upload sends the path inside the chosen folder as
        // the field name, which is tier 7's `Artist/Album/01 Title.mp3`.
        relativePath: audio.originalName.includes('/') ? audio.originalName : undefined,
        acoustic: acousticNeighbour && {
          artistId: acousticNeighbour.artistId,
          artistName: acousticNeighbour.artistName,
        },
        attestation: request.attestation,
        report,
        identity,
        verifiedIsrc: verifiedRecording,
      });

      if (!gate.allowed) {
        res.status(gate.status).json(gate.outcome);
        return;
      }

      const trackId = await publishContribution({
        uploaderOxyUserId: userId,
        artistId: gate.artistId,
        artistName: gate.artistName,
        requiresAttestation: gate.requiresAttestation,
        attestation: request.attestation,
        metadata,
        overrides: {
          ...overrides,
          // A thumbnail is fine in somebody's own library and wrong on an album
          // page every listener sees, so the catalogue only takes artwork that
          // cleared the size floor.
          coverArt:
            request.coverArt ??
            (embeddedCover?.catalogEligible ? embeddedCover.imageId : undefined),
          isExplicit: request.isExplicit,
        },
        format,
        filePath,
        fingerprint,
        report,
        identity,
        verifiedIsrc: verifiedRecording,
        ip: req.ip,
        userAgent: req.get('user-agent'),
      });

      const outcome: UploadOutcome = { outcome: 'published', trackId };
      res.status(201).json(outcome);
    } catch (error: unknown) {
      /**
       * The one catch on this path, and it spans multer, `ffprobe`, `fpcalc`,
       * three network lookups, S3 and every database write — so which branch it
       * takes decides which subsystem an operator is sent to.
       *
       * A driver error's MESSAGE is the failing statement and its bound
       * parameters. On this route those parameters are the upload itself: the
       * whole raw ID3 block, lyrics, comments, publisher — so this is the worst
       * route to log one verbatim. See `describeDriverError`.
       *
       * The CLASSIFIER is the load-bearing half, not the formatter.
       * `sqlStateOf(err) !== undefined` is true of any error carrying a string
       * `code`, so it would send an `ENOENT` on the multer temp file or an
       * `ENOSPC` staging the bytes down the redacted branch and discard the one
       * message worth having. `isDriverError` tests for the statement payload
       * instead.
       */
      if (isDriverError(error)) {
        logger.error('[uploads] upload failed: the database refused the write', {
          driver: describeDriverError(error),
        });
      } else {
        logger.error('[uploads] upload failed', {
          message: getErrorMessage(error),
          stack: getErrorStack(error),
        });
      }
      if (!res.headersSent) {
        res.status(500).json({
          error: 'Upload failed',
          // Same reasoning as the log above, and it matters more here: this
          // reaches a CLIENT. `details` is development-only, but a developer's
          // console is still the wrong place for another user's tag block.
          ...(env.NODE_ENV === 'development' &&
            !isDriverError(error) && { details: getErrorMessage(error) }),
        });
      }
    } finally {
      await intake.dispose();
    }
  });
};

// ── GET /api/uploads ─────────────────────────────────────────────────────────

/** The caller's own locker, newest first. Never anybody else's — there is no id parameter. */
export const listUploads = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!isPostgresConnected()) {
      res.status(503).json({ error: 'Database not available' });
      return;
    }

    const userId = getRequiredOxyUserId(req);
    const limit = parseBoundedLimit(req.query.limit, 50);
    const offset = parseOffset(req.query.offset);

    const { uploads, total } = await listOwnedUploads(userId, limit, offset);
    // One image read for the page, not one per row.
    const images = await loadImageVariants(uploads.flatMap(uploadImageIds));

    res.json({
      uploads: uploads.map((upload) => toUploadTrackDto(upload, images)),
      total,
      hasMore: offset + uploads.length < total,
    });
  } catch (error) {
    next(error);
  }
};

// ── GET /api/uploads/albums ──────────────────────────────────────────────────

/**
 * The caller's locker, grouped into albums.
 *
 * There is no per-user `Album` collection and there must not be one — a private
 * file may not create a catalog container, and that constraint is the reason the
 * locker stores a computed `albumKey` instead. Album pages are an aggregation
 * over that key, which gives the full release structure with zero catalog
 * contamination.
 *
 * Runs against `{ownerOxyUserId, albumKey, discNumber, trackNumber}`, the exact
 * index foundation built for it: the owner match and the grouping key are its
 * leading fields, and the sort inside each release is the rest of it, so the
 * whole thing is served from the index without an in-memory sort.
 *
 * Owner scope comes from the session and appears in the FIRST stage. Never from
 * a parameter — there is no route by which a caller can name someone else.
 */
export const listUploadAlbums = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!isPostgresConnected()) {
      res.status(503).json({ error: 'Database not available' });
      return;
    }

    const userId = getRequiredOxyUserId(req);

    const grouped = await listLockerAlbums(userId);

    res.json({
      albums: grouped.map((album) => ({
        albumKey: album.albumKey,
        albumName: album.albumName ?? undefined,
        albumArtistName: album.albumArtistName ?? undefined,
        year: album.year ?? undefined,
        coverArt: normalizeImageRef(album.coverArtId),
        trackCount: album.trackCount,
        totalDuration: album.totalDuration,
        trackIds: album.trackIds,
      })),
      total: grouped.length,
    });
  } catch (error) {
    next(error);
  }
};

// ── GET /api/uploads/:id ─────────────────────────────────────────────────────

export const getUpload = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const userId = getRequiredOxyUserId(req);
    const uploadId = getParam(req, 'id');
    if (!isLiveEntityId(uploadId)) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    const upload = await findOwnedUpload(uploadId, userId);
    if (!upload) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    res.json(toUploadTrackDto(upload, await loadImageVariants(uploadImageIds(upload))));
  } catch (error) {
    next(error);
  }
};

// ── PATCH /api/uploads/:id ───────────────────────────────────────────────────

/**
 * Correct the metadata that was read out of the file.
 *
 * Explicit field-by-field assignment from the parsed body; the request is never
 * spread onto the document, so `ownerOxyUserId`, `sha256`, `audioSource`,
 * `matchedTrackId`, `expiresAt` and the retention stamps are all unreachable from
 * here. `duration` is likewise absent from the editable set — it is measured, and
 * a listener typing over it would break the fuzzy-dedup window and the scrubber.
 */
export const updateUpload = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const userId = getRequiredOxyUserId(req);
    const uploadId = getParam(req, 'id');
    if (!isLiveEntityId(uploadId)) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    const parsed = updateUserUploadRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request body', details: parsed.error.issues });
      return;
    }

    const upload = await findOwnedUpload(uploadId, userId);
    if (!upload) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    const updates = parsed.data;

    if (updates.coverArt !== undefined && !isLiveEntityId(updates.coverArt)) {
      res.status(400).json({
        error: 'Invalid coverArt',
        message: 'coverArt must be an image id.',
      });
      return;
    }

    /**
     * Built key by key from the PARSED body, never spread from it.
     *
     * `undefined` means "the client did not send this field", so it is omitted
     * from the `set` rather than written as null — the difference between
     * leaving an album name alone and clearing it. Everything absent from this
     * object (`ownerOxyUserId`, `sha256`, the storage keys, `matchedTrackId`,
     * `expiresAt` and the retention stamps) is unreachable from here, which is
     * the same guarantee the field-by-field assignment gave.
     */
    const changes: Partial<typeof userUploads.$inferInsert> = {};
    if (updates.title !== undefined) changes.title = updates.title;
    if (updates.artistName !== undefined) changes.artistName = updates.artistName;
    if (updates.albumName !== undefined) changes.albumName = updates.albumName;
    if (updates.trackNumber !== undefined) changes.trackNumber = updates.trackNumber;
    if (updates.discNumber !== undefined) changes.discNumber = updates.discNumber;
    if (updates.year !== undefined) changes.year = updates.year;
    if (updates.genres !== undefined) changes.genres = updates.genres;
    if (updates.coverArt !== undefined) {
      changes.coverArtId = updates.coverArt;
      const colors = await getStoredImageColors(updates.coverArt);
      /**
       * `?? null`, because `undefined` and `null` mean different things here.
       *
       * Drizzle's `buildUpdateSet` DROPS every `undefined`-valued key
       * (`pg-core/dialect.js` filters on `set[colName] !== void 0`), so
       * `undefined` means "leave this column alone" and only `null` clears it.
       *
       * The new cover decides both accents, including deciding they are absent
       * — `storeImageAsset` takes the palette as OPTIONAL input, so an image
       * with no colours is reachable. Without the coalesce, changing to such an
       * image leaves the PREVIOUS cover's accents on the row forever, and the
       * client renders a palette belonging to artwork that is no longer there.
       *
       * The general rule: in drizzle `undefined` is "leave alone" and `null` is
       * "clear", so every `.set()` has to say which it means. The conditional
       * spreads elsewhere in this vertical
       * (`ingestUserUpload`, `resolvePendingArtistClaim`) are the OTHER
       * intent — "leave alone" — and are correct as they stand.
       */
      changes.primaryColor = colors?.primaryColor ?? null;
      changes.secondaryColor = colors?.secondaryColor ?? null;
    }

    /**
     * An empty body is a no-op, and it has to be handled rather than sent.
     *
     * `db.update(...).set({})` is a SQL syntax error — so a PATCH with no
     * recognised fields would 500 instead of echoing the row back.
     */
    const [updated] =
      Object.keys(changes).length > 0
        ? await getDb()
            .update(userUploads)
            .set(changes)
            .where(eq(userUploads.id, upload.id))
            .returning(UPLOAD_COLUMNS)
        : [upload];

    res.json(toUploadTrackDto(updated, await loadImageVariants(uploadImageIds(updated))));
  } catch (error) {
    next(error);
  }
};

// ── DELETE /api/uploads/:id ──────────────────────────────────────────────────

/**
 * Delete a locker file for good — bytes first, then the document.
 *
 * That order, never the reverse: a failure after the objects are gone leaves a
 * row pointing at nothing, which is recoverable. A failure after the row is gone
 * leaves audio in the bucket that nothing will ever name again.
 *
 * The object list comes from the compliance purge helper rather than a second
 * implementation here, because it carries the guard that refuses to sweep an HLS
 * prefix which does not contain this upload's own id.
 */
export const deleteUpload = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const userId = getRequiredOxyUserId(req);
    const uploadId = getParam(req, 'id');
    if (!isLiveEntityId(uploadId)) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    const upload = await findOwnedUploadIncludingDeleted(uploadId, userId);
    if (!upload) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    const hls = (await loadUploadHls([upload.id])).get(upload.id) ?? [];
    await deleteUploadStoredObjects({ ...upload, hls });

    /**
     * The row takes its HLS ladder, its provenance markers AND its AES key with
     * it — all three are real `ON DELETE cascade` children of `user_uploads`.
     *
     * `track_keys` became one of them in the split (`schema/trackKeys.ts`).
     * This handler used to carry an explicit `delete(trackKeys)` line beside
     * the row delete, because the polymorphic column could hold no foreign key;
     * that line is gone rather than kept as a belt-and-braces duplicate. It was
     * the reason the defect it worked around went unnoticed for so long — the
     * sweeper deleted the same rows on a timer with no equivalent line, so
     * every file it removed left its key behind, and the two paths disagreeing
     * looked like an oversight in one caller rather than a missing constraint.
     */
    await deleteUploads([upload.id]);

    res.status(204).send();
  } catch (error) {
    next(error);
  }
};

// ── POST /api/uploads/:id/promote ────────────────────────────────────────────

/**
 * Contribute a file already in the locker to the public catalogue.
 *
 * The locker copy is KEPT and pointed at the new track through `matchedTrackId`.
 * That is not sentiment about the uploader's file: it is what makes the
 * compliance purge reach these bytes. `purgeLockerCopiesOfTrack` finds locker
 * copies by `matchedTrackId` first, so if the track it created is ever taken
 * down, the file that created it goes with it instead of quietly surviving the
 * takedown of its own publication.
 *
 * The bytes are staged through a temp file rather than copied in the bucket:
 * catalogue ingest reads the audio at the TRACK's key, and the two key spaces are
 * deliberately separate so a locker object is never addressable as catalogue.
 */
export const promoteUpload = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  let stagedDir: string | undefined;

  try {
    if (!isPostgresConnected()) {
      res.status(503).json({ error: 'Database not available' });
      return;
    }

    const userId = getRequiredOxyUserId(req);
    const uploadId = getParam(req, 'id');
    if (!isLiveEntityId(uploadId)) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    const upload = await findOwnedUploadForPromotion(uploadId, userId);
    if (!upload) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    if (upload.matchedTrackId) {
      res.status(409).json({
        error: 'Already published',
        message: 'This file has already been contributed to the catalogue.',
      });
      return;
    }

    // Both halves of what was one embedded `audioSource` subdocument: a row
    // carrying a key and no format is a shape the old single check could not
    // produce and two flattened columns can.
    if (upload.status !== 'ready' || !upload.audioSourceKey || !upload.audioSourceFormat) {
      res.status(409).json({
        error: 'Upload not ready',
        message: 'This file is still being processed.',
      });
      return;
    }
    const audioSource = { key: upload.audioSourceKey, format: upload.audioSourceFormat };

    const rawBody: Record<string, unknown> = req.body ?? {};
    const parsed = uploadTrackRequestSchema.safeParse({
      ...normalizeMultipartFields(rawBody),
      destination: 'public',
    });
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request body', details: parsed.error.issues });
      return;
    }
    const request = parsed.data;

    // Stage the stored bytes locally: every screening tool wants a path, and the
    // catalogue's ingest reads from the track's own key, not the locker's.
    stagedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-'));
    const stagedPath = path.join(stagedDir, `source.${audioSource.format}`);
    const { stream } = await openAudioObject(audioSource.key);
    await new Promise<void>((resolve, reject) => {
      const destination = fs.createWriteStream(stagedPath);
      stream.pipe(destination);
      destination.on('finish', resolve);
      destination.on('error', reject);
      stream.on('error', reject);
    });

    const metadata = await extractMetadata(stagedPath);

    /**
     * Run the dedup chain again before publishing.
     *
     * The catalogue has moved on since this file was stored: the recording may
     * have been uploaded by its actual artist in the meantime, and contributing
     * it now would create a second copy of a track that is already there. A
     * catalogue hit answers `matched` and links the locker file to the track it
     * turned out to be — which is also what puts these bytes inside the reach of
     * a future takedown of that track.
     */
    const match = await matchCatalog(
      {
        sha256: upload.sha256,
        durationSec: metadata.technical.durationSec,
        title: request.title ?? upload.title,
        artistName: request.artistName ?? upload.artistName ?? undefined,
        isrc: metadata.isrc,
        fingerprint: upload.fingerprint,
      },
      userId,
    );

    if (match.kind === 'track') {
      await getDb()
        .update(userUploads)
        .set({ matchedTrackId: match.trackId })
        .where(eq(userUploads.id, upload.id));
      const outcome: UploadOutcome = { outcome: 'matched', trackId: match.trackId };
      res.status(200).json(outcome);
      return;
    }

    // Only the `none` arm carries acoustic evidence: a locker hit here is this
    // file finding ITSELF, which says nothing about the catalogue.
    const promoteAcoustic = match.kind === 'none' ? match.nearestFingerprint : undefined;

    /**
     * The same acoustic identification the direct upload performs, and it has to
     * happen here too rather than being inherited from the locker record: the
     * lookup is deliberately skipped for a private file, so promotion is the
     * FIRST time this recording is asked about. Without it, filing a rip in the
     * locker and promoting it a minute later would be the way around the block.
     *
     * The stored fingerprint is reused, so promotion costs no extra decode.
     */
    const promoteFingerprint: Fingerprint | undefined =
      upload.fingerprint.length > 0 && upload.fingerprintDurationSec !== null
        ? { values: upload.fingerprint, durationSec: upload.fingerprintDurationSec }
        : undefined;
    const identity = await identifyForPublication(promoteFingerprint);

    const { report } = await collectProvenanceSignals(metadata, {
      ...(promoteAcoustic && {
        foreignFingerprintMatch: {
          trackId: promoteAcoustic.trackId,
          artistName: promoteAcoustic.artistName,
          bitErrorRate: promoteAcoustic.bitErrorRate,
        },
      }),
      ...acousticEvidence(identity),
    });

    /**
     * The same tier-3 check the direct upload performs, for the same reason it
     * performs the acoustic lookup here rather than inheriting one: promotion is
     * a PUBLICATION, and every rule the public path enforces has to hold on it
     * or filing a file privately first becomes the way around them. Omitting it
     * would leave a supplied ISRC silently ignored on this path — the quiet
     * failure this feature exists to prevent.
     */
    const claim =
      report.verdict === 'commercial'
        ? { accepted: true as const, recording: undefined }
        : await verifyClaimedIsrc({
            claimed: request.isrc,
            identified: metadata.isrc?.trim() || identity?.isrc,
            metadata,
            report,
          });

    if (!claim.accepted) {
      res.status(claim.status).json(claim.outcome);
      return;
    }

    const gate = await screenPublicContribution({
      uploaderOxyUserId: userId,
      metadata,
      declaredArtistName: request.artistName ?? upload.artistName ?? undefined,
      acoustic: promoteAcoustic && {
        artistId: promoteAcoustic.artistId,
        artistName: promoteAcoustic.artistName,
      },
      attestation: request.attestation,
      report,
      identity,
      verifiedIsrc: claim.recording,
    });

    if (!gate.allowed) {
      res.status(gate.status).json(gate.outcome);
      return;
    }

    const catalogCoverEligible = await isCatalogEligibleImage(upload.coverArtId ?? undefined);

    const trackId = await publishContribution({
      uploaderOxyUserId: userId,
      artistId: gate.artistId,
      artistName: gate.artistName,
      requiresAttestation: gate.requiresAttestation,
      attestation: request.attestation,
      metadata,
      overrides: {
        // `?? undefined` on every optional: a Postgres null is not the absent
        // value `??` falls through on, so `request.x ?? upload.x` would hand a
        // literal null to a field the DTO declares optional.
        title: request.title ?? upload.title,
        artistName: request.artistName ?? upload.artistName ?? undefined,
        albumName: request.albumName ?? upload.albumName ?? undefined,
        trackNumber: request.trackNumber ?? upload.trackNumber ?? undefined,
        discNumber: request.discNumber ?? upload.discNumber ?? undefined,
        year: request.year ?? upload.year ?? undefined,
        genres: request.genres ?? upload.genres,
        // The locker's own artwork was stored whatever its size; the catalogue
        // takes it only if it cleared the floor. Read from the stored asset's
        // recorded dimensions rather than re-measuring — and re-uploading — the
        // same image.
        coverArt:
          request.coverArt ?? (catalogCoverEligible ? (upload.coverArtId ?? undefined) : undefined),
        isExplicit: request.isExplicit,
      },
      format: audioSource.format,
      filePath: stagedPath,
      fingerprint: promoteFingerprint,
      report,
      identity,
      verifiedIsrc: claim.recording,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    await getDb()
      .update(userUploads)
      .set({ matchedTrackId: trackId, resolvedArtistId: gate.artistId })
      .where(eq(userUploads.id, upload.id));

    const outcome: UploadOutcome = { outcome: 'published', trackId };
    res.status(201).json(outcome);
  } catch (error) {
    next(error);
  } finally {
    if (stagedDir) {
      fs.rmSync(stagedDir, { recursive: true, force: true });
    }
  }
};

// ── GET /api/uploads/:id/stream ──────────────────────────────────────────────

/**
 * Issue a playback session for a locker file.
 *
 * Mirrors `stream.controller`'s resolver, with two differences that matter:
 * ownership is part of the query that loads the document (so a different session
 * gets 404, not 403 — a stranger must not learn that an id exists), and the
 * bitrate cap is the locker ladder rather than the subscription entitlement.
 *
 * This is also where a play is recorded, which is what pushes `expiresAt` a year
 * forward. Minting a session IS the play: it is the one point every client, on
 * every platform, has to pass through to hear the file.
 */
export const getUploadStream = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const uploadId = getParam(req, 'id');
    if (!isLiveEntityId(uploadId)) {
      res.status(400).json({ error: 'Invalid upload id' });
      return;
    }

    // The resolver MINTS tokens, so it requires a real session — a stream token
    // cannot be used to mint another one.
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const upload = await findOwnedUpload(uploadId, userId);
    if (!upload) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    if (upload.status === 'processing') {
      res.status(409).json({ error: 'Upload processing' });
      return;
    }

    // The owner's private file in Oxy Files (ADR 0043 stage 4c): a play session
    // for them alone, its key released only to the owner
    // (`audioKeyAuthorization.ts`). Anything Oxy cannot serve plays from the
    // legacy ladder below.
    const oxy = await decideOxyPlayback({
      audioFileId: upload.audioFileId,
      endUserId: userId,
      maxBitrateKbps: LOCKER_MAX_BITRATE_KBPS,
      durationSec: upload.duration,
    });
    if (oxy.kind === 'oxy') {
      await recordUploadPlay(uploadId, userId);
      res.set('Cache-Control', CACHE_CONTROL_NO_STORE);
      res.set('Vary', 'Authorization');
      res.status(200).json(oxy.stream);
      return;
    }
    if (oxy.kind === 'withdrawn') {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    // The ladder is `user_upload_hls_renditions` now, so "has a playable
    // rendition" is a second read rather than a field on the row. It is loaded
    // AFTER the status checks above, which is what keeps the locker listing —
    // the hot path — free of a join it never looks at.
    const hls = (await loadUploadHls([upload.id])).get(upload.id) ?? [];
    if (oxy.ladderPending && hls.length === 0) {
      res.status(409).json({ error: 'Upload processing' });
      return;
    }
    if (upload.status !== 'ready' || !upload.hlsMasterKey || hls.length === 0) {
      res.status(422).json({ error: 'Upload not playable' });
      return;
    }

    const token = mintStreamToken(
      { trackId: uploadId, userId, maxBitrateKbps: LOCKER_MAX_BITRATE_KBPS },
      LOCKER_STREAM_SESSION_TTL_SEC,
    );
    const url = `${env.STREAM_KEY_BASE_URL}/api/uploads/${uploadId}/stream/master.m3u8?t=${token}`;
    const expiresAt = new Date(Date.now() + LOCKER_STREAM_SESSION_TTL_SEC * 1000).toISOString();

    await recordUploadPlay(uploadId, userId);

    res.set('Cache-Control', CACHE_CONTROL_NO_STORE);
    res.set('Vary', 'Authorization');
    res.status(200).json({ url, type: 'hls', expiresAt });
  } catch (error) {
    next(error);
  }
};

/** GET /api/uploads/:id/stream/key — the raw AES-128 key, never cached. */
export const getUploadStreamKey = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const uploadId = getParam(req, 'id');
    if (!isLiveEntityId(uploadId)) {
      res.status(400).json({ error: 'Invalid upload id' });
      return;
    }

    const access = resolveUploadAccess(req, uploadId);
    if (!access.ok) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const upload = await findOwnedUpload(uploadId, access.ownerOxyUserId);
    if (!upload) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    // `track_keys.user_upload_id`, NOT `track_id`: the table carries one column
    // per id space (see `schema/trackKeys.ts`), and this endpoint holds a
    // locker upload id. `storePackagedHls` files it under the same arm from
    // `ingestUserUpload`.
    const [trackKey] = await getDb()
      .select({ keyHex: trackKeys.keyHex })
      .from(trackKeys)
      .where(eq(trackKeys.userUploadId, uploadId))
      .limit(1);
    if (!trackKey) {
      res.status(404).json({ error: 'Key not found' });
      return;
    }

    res.set('Content-Type', CONTENT_TYPE_OCTET_STREAM);
    res.set('Cache-Control', CACHE_CONTROL_NO_STORE);
    res.status(200).send(Buffer.from(trackKey.keyHex, 'hex'));
  } catch (error) {
    next(error);
  }
};

/** GET /api/uploads/:id/stream/master.m3u8 */
export const getUploadMasterPlaylist = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const uploadId = getParam(req, 'id');
    if (!isLiveEntityId(uploadId)) {
      res.status(400).json({ error: 'Invalid upload id' });
      return;
    }

    const access = resolveUploadAccess(req, uploadId);
    if (!access.ok) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const upload = await findOwnedUpload(uploadId, access.ownerOxyUserId);
    if (!upload) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    if (upload.status === 'processing') {
      res.status(409).json({ error: 'Upload processing' });
      return;
    }

    const hls = (await loadUploadHls([upload.id])).get(upload.id) ?? [];
    if (!upload.hlsMasterKey || hls.length === 0) {
      res.status(404).json({ error: 'Master playlist not available' });
      return;
    }

    const token = resolveManifestToken(req, uploadId, access.ownerOxyUserId, access.maxBitrateKbps);
    const playlist = await buildMasterPlaylistFor(
      { id: uploadId, hls },
      {
        token,
        baseUrl: env.STREAM_KEY_BASE_URL,
        maxBitrateKbps: access.maxBitrateKbps,
        basePath: `/api/uploads/${uploadId}/stream`,
      },
    );

    res.set('Content-Type', CONTENT_TYPE_HLS_PLAYLIST);
    res.set('Cache-Control', CACHE_CONTROL_PRIVATE_SHORT);
    res.set('Vary', 'Authorization');
    res.status(200).send(playlist);
  } catch (error) {
    next(error);
  }
};

/** GET /api/uploads/:id/stream/v/:variant — e.g. `160.m3u8`. */
export const getUploadVariantPlaylist = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const uploadId = getParam(req, 'id');
    if (!isLiveEntityId(uploadId)) {
      res.status(400).json({ error: 'Invalid upload id' });
      return;
    }

    const access = resolveUploadAccess(req, uploadId);
    if (!access.ok) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const upload = await findOwnedUpload(uploadId, access.ownerOxyUserId);
    if (!upload) {
      res.status(404).json({ error: 'Upload not found' });
      return;
    }

    const hls = (await loadUploadHls([upload.id])).get(upload.id) ?? [];
    if (hls.length === 0) {
      res.status(404).json({ error: 'Variant playlist not available' });
      return;
    }

    const variantParam = getParam(req, 'variant');
    const bitrateKbps = parseInt(variantParam.replace(/\.m3u8$/i, ''), 10);
    if (!Number.isInteger(bitrateKbps) || bitrateKbps <= 0) {
      res.status(400).json({ error: 'Invalid variant' });
      return;
    }

    if (!hls.some((rendition) => rendition.bitrateKbps === bitrateKbps)) {
      res.status(404).json({ error: `No rendition at ${bitrateKbps} kbps` });
      return;
    }

    // Enforced server-side even though the locker ladder has a single rung: the
    // cap lives in the token, and a tampered client must not be able to ask for
    // more than the token it was given allows.
    if (bitrateKbps > access.maxBitrateKbps) {
      res.status(403).json({ error: 'Quality not permitted' });
      return;
    }

    const token = resolveManifestToken(req, uploadId, access.ownerOxyUserId, access.maxBitrateKbps);
    const playlist = await buildVariantPlaylistFor(
      { id: uploadId, hls },
      {
        bitrateKbps,
        token,
        baseUrl: env.STREAM_KEY_BASE_URL,
        basePath: `/api/uploads/${uploadId}/stream`,
      },
    );

    res.set('Content-Type', CONTENT_TYPE_HLS_PLAYLIST);
    res.set('Cache-Control', CACHE_CONTROL_PRIVATE_SHORT);
    res.set('Vary', 'Authorization');
    res.status(200).send(playlist);
  } catch (error) {
    next(error);
  }
};

/**
 * The token to embed in manifest URLs: reuse the caller's `?t=` when it has one
 * (native players carry it through every sub-request), otherwise mint a fresh one
 * for a bearer request.
 */
function resolveManifestToken(
  req: AuthRequest,
  uploadId: string,
  ownerOxyUserId: string,
  maxBitrateKbps: number,
): string {
  const rawToken = req.query?.t;
  if (typeof rawToken === 'string' && rawToken) return rawToken;
  return mintStreamToken(
    { trackId: uploadId, userId: ownerOxyUserId, maxBitrateKbps },
    LOCKER_STREAM_SESSION_TTL_SEC,
  );
}
