import { getAccountDisplayName } from '@oxy.so/core';
import type { User } from '@oxy.so/core';
import type { SearchUser } from '@syra/shared-types';
import { oxy } from '../../oxyClient';
import { logger } from '../../utils/logger';
import { describeErrorSafely } from '../../utils/error';
import { withTimeout } from '../../utils/withTimeout';

/**
 * How long a search waits for the Oxy profile lookup.
 *
 * Profiles are not ours: they come from another service, and a cold lookup was
 * measured at 5.3s in production (`q=Love&category=users`) against 0.3s for every
 * catalogue category. `category=all` waits for every category, so without a
 * deadline the slowest — always this one — set the latency of the whole search,
 * and the client's 5s request timeout turned a missing side list into a
 * results page stuck on skeletons until its retries ran out. The catalogue is
 * what the listener searched for; profiles join it when they are quick.
 */
export const OXY_USER_SEARCH_DEADLINE_MS = 1500;

/** The part of the Oxy client this module uses, so a test can stand in for it. */
export interface OxyUserSearchClient {
  users: {
    search(
      query: string,
      options: { limit: number; offset: number },
    ): Promise<{ data?: User[]; pagination?: { total?: number } }>;
  };
}

export function formatOxyUser(profile: User): SearchUser {
  return {
    id: profile.id,
    username: profile.username,
    displayName: getAccountDisplayName(profile),
    avatar: profile.avatar || undefined,
    bio: profile.bio || undefined,
    followers: profile._count?.followers,
    following: profile._count?.following,
  };
}

/**
 * Oxy profiles matching `query`, and the total number that match.
 *
 * Never rejects and never waits past `deadlineMs`: a failed or slow lookup is
 * "no profiles this time" (logged), because it is an enrichment of a search
 * whose catalogue results must not depend on it.
 */
export async function searchOxyUsers(
  query: string,
  limit: number,
  offset: number,
  options: { client?: OxyUserSearchClient; deadlineMs?: number } = {},
): Promise<[SearchUser[], number]> {
  const client = options.client ?? oxy;
  const deadlineMs = options.deadlineMs ?? OXY_USER_SEARCH_DEADLINE_MS;
  const none: [SearchUser[], number] = [[], 0];
  const lookup = client.users
    .search(query, { limit, offset })
    .then((response): [SearchUser[], number] => {
      const users = (response.data || []).map(formatOxyUser);
      return [users, response.pagination?.total ?? users.length];
    })
    .catch((error: unknown) => {
      logger.warn('Failed searching Oxy profiles', { query, error: describeErrorSafely(error) });
      return none;
    });

  const settled = await withTimeout<[SearchUser[], number] | null>(lookup, deadlineMs, null);
  if (settled === null) {
    logger.warn('Oxy profile search missed its deadline', { query, deadlineMs });
    return none;
  }
  return settled;
}
