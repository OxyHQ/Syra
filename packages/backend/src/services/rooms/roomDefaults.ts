/**
 * The category and language a room starts with when its host did not choose.
 *
 * Both come from the host's profile, never from a guess about the room: the
 * language is the profile's primary language (its Oxy account's first locale,
 * `es-MX` → `es`), the category is the one of the host's own latest categorised
 * room. Either is `undefined` when the profile says nothing, and the room is
 * then created without it — a missing value is honest, a wrong one is filtered
 * on.
 */

import { getPrimaryLanguage } from '@oxy.so/core';
import { findLatestCategoryForHost, parseLanguageCode } from '../../db/rooms/rooms';
import type { RoomCategory } from '../../db/rooms/types';
import { oxy } from '../../oxyClient';
import { describeErrorSafely } from '../../utils/error';
import { logger } from '../../utils/logger';

export interface RoomDefaults {
  category?: RoomCategory;
  language?: string;
}

/** The profile's primary language as a room language, or `undefined`. */
export async function inferProfileLanguage(oxyUserId: string): Promise<string | undefined> {
  try {
    const [user] = await oxy.users.getMany([oxyUserId]);
    return parseLanguageCode(getPrimaryLanguage(user));
  } catch (error) {
    // A profile that cannot be read costs the default, not the request.
    logger.warn('Could not read the profile language for a room default', {
      error: describeErrorSafely(error),
    });
    return undefined;
  }
}

/** What the host's profile implies for the fields they left empty. */
export async function inferRoomDefaults(
  hostOxyUserId: string,
  missing: { category: boolean; language: boolean },
): Promise<RoomDefaults> {
  const [language, category] = await Promise.all([
    missing.language ? inferProfileLanguage(hostOxyUserId) : undefined,
    missing.category ? findLatestCategoryForHost(hostOxyUserId) : undefined,
  ]);
  return {
    ...(category ? { category } : {}),
    ...(language ? { language } : {}),
  };
}
