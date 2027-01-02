/**
 * What a radio station's fields may hold, checked once for every way in: the admin
 * routes and the operator command both parse with these.
 */

import { getPrimaryLanguage } from '@oxy.so/core';
import { parseLanguageCode, parseRoomCategory } from '../../db/rooms/rooms';
import type { RadioPlayback } from '../../db/rooms/radio';
import type { RoomCategory } from '../../db/rooms/types';
import { RADIO_PLAYBACK_MODES } from '../../db/schema/rooms';
import { validatePlayableAudioUrl } from '../../routes/rooms.routes';

export const STATION_NAME_MAX = 120;
export const LICENCE_NAME_MAX = 120;
export const URL_MAX = 2048;

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

export function parseText(value: unknown, field: string, max: number): Parsed<string> {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return { ok: false, message: `${field} is required` };
  }
  const trimmed = value.trim();
  if (trimmed.length > max) return { ok: false, message: `${field} is too long` };
  return { ok: true, value: trimmed };
}

/** An http(s) URL, which is all a link or a stream may be. */
export function parseHttpUrl(value: unknown, field: string): Parsed<string> {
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

export interface Licence {
  name: string;
  url: string;
}

/** A licence is a name and the page that states it, or nothing: never one without the other. */
export function parseLicence(name: unknown, url: unknown): Parsed<Licence | null> {
  const hasName = name !== undefined && name !== null && name !== '';
  const hasUrl = url !== undefined && url !== null && url !== '';
  if (!hasName && !hasUrl) return { ok: true, value: null };
  if (hasName !== hasUrl) {
    return { ok: false, message: 'licenceName and licenceUrl go together' };
  }
  const parsedName = parseText(name, 'licenceName', LICENCE_NAME_MAX);
  if (!parsedName.ok) return parsedName;
  const parsedUrl = parseHttpUrl(url, 'licenceUrl');
  if (!parsedUrl.ok) return parsedUrl;
  return { ok: true, value: { name: parsedName.value, url: parsedUrl.value } };
}

/** `undefined` when absent, the category when valid, and an error when given but unknown. */
export function parseOptionalCategory(value: unknown): Parsed<RoomCategory | undefined> {
  if (value === undefined || value === null || value === '') return { ok: true, value: undefined };
  const category = parseRoomCategory(value);
  return category
    ? { ok: true, value: category }
    : { ok: false, message: 'category is not a known category' };
}

export function parseOptionalLanguage(value: unknown): Parsed<string | undefined> {
  if (value === undefined || value === null || value === '') return { ok: true, value: undefined };
  const language = parseLanguageCode(value);
  return language
    ? { ok: true, value: language }
    : { ok: false, message: 'language must be a language code such as "es"' };
}

export function parseOptionalPlayback(value: unknown): Parsed<RadioPlayback | undefined> {
  if (value === undefined || value === null || value === '') return { ok: true, value: undefined };
  return (RADIO_PLAYBACK_MODES as readonly string[]).includes(value as string)
    ? { ok: true, value: value as RadioPlayback }
    : { ok: false, message: 'playback must be direct, ingress or relay' };
}

/** A profile's primary language as a room language. */
export function profileLanguage(
  user: Parameters<typeof getPrimaryLanguage>[0],
): string | undefined {
  return parseLanguageCode(getPrimaryLanguage(user));
}

/**
 * The same probe a room's stream goes through before LiveKit is asked to pull it
 * (`validatePlayableAudioUrl`): a reachable public http(s) URL serving audio.
 */
export async function validatePlayableStream(
  url: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const result = await validatePlayableAudioUrl(url, 'stream');
  return result.ok ? result : { ok: false, message: result.message };
}
