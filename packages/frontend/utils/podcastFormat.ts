/**
 * Formatting helpers for podcast episode metadata (duration + publish date).
 */
import { calendarDaysBetween } from '@oxy.so/utils/date';
import { Parser } from 'htmlparser2';

/**
 * Format an episode duration (seconds) as a human label.
 * Long-form: `1 hr 23 min`; short-form: `42 min`; sub-minute: `45 sec`.
 */
export function formatEpisodeDuration(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) {
    return '';
  }
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) {
    return minutes > 0 ? `${hours} hr ${minutes} min` : `${hours} hr`;
  }
  if (minutes > 0) {
    return `${minutes} min`;
  }
  return `${total} sec`;
}

/**
 * Format an episode `pubDate` ISO string as a relative label for recent dates
 * (`Today`, `Yesterday`, `3 days ago`) and an absolute date beyond a week.
 */
export function formatPubDate(pubDate: string | undefined): string {
  if (!pubDate) {
    return '';
  }
  const parsed = Date.parse(pubDate);
  if (!Number.isFinite(parsed)) {
    return '';
  }

  const diffDays = calendarDaysBetween(new Date(parsed), new Date());

  if (diffDays <= 0) {
    return 'Today';
  }
  if (diffDays === 1) {
    return 'Yesterday';
  }
  if (diffDays < 7) {
    return `${diffDays} days ago`;
  }
  return new Date(parsed).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

const hiddenElements = new Set(['script', 'style', 'template']);

/**
 * Read feed descriptions as text for React Native Text and SEO metadata.
 * The parser decodes each entity once. Consumers must render the result as text.
 */
export function stripHtml(html: string | undefined): string {
  if (!html) return '';

  const parts: string[] = [];
  let hidden = 0;
  const parser = new Parser({
    onopentag(name) {
      if (hiddenElements.has(name)) hidden++;
      if (!hidden && name === 'br') parts.push('\n');
    },
    ontext(text) {
      if (!hidden) parts.push(text);
    },
    onclosetag(name) {
      if (hiddenElements.has(name)) hidden--;
      if (!hidden && name === 'p') parts.push('\n\n');
    },
  });
  parser.end(html);
  return parts
    .join('')
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Remaining-time label for an in-progress episode (`12 min left`).
 */
export function formatRemaining(positionSec: number, durationSec: number): string {
  const remaining = Math.max(0, durationSec - positionSec);
  if (remaining <= 0) {
    return 'Played';
  }
  return `${formatEpisodeDuration(remaining)} left`;
}

/**
 * The i18n key naming why an OWNED show is or is not fully public.
 *
 * `status` and `visibility` are two independent axes on the server (see the
 * backend's `db/podcasts/visibility.ts`), and a creator can be blocked by
 * either — so this collapses them into ONE label, most restrictive first, and
 * `live` is reserved for the single combination where nothing is holding the
 * show back. A creator whose show is both unpublished and private is told the
 * harder-to-undo of the two rather than a label that hides one behind the other.
 *
 * The order is the point: `removed` is the platform's and cannot be undone by
 * the creator, `unavailable` is their own unpublish, and the visibility ladder
 * is narrowest first. Reversing any pair would report a show as reachable when
 * it is not.
 *
 * Owned shows only. A subscriber never sees these — a show in a state other than
 * active-and-not-private has already left their library.
 */
export function ownedShowStateKey(show: { status: string; visibility: string }): string {
  if (show.status === 'removed') return 'library.showState.removed';
  if (show.status !== 'active') return 'library.showState.unpublished';
  if (show.visibility === 'private') return 'library.showState.private';
  if (show.visibility === 'unlisted') return 'library.showState.unlisted';
  return 'library.showState.live';
}
