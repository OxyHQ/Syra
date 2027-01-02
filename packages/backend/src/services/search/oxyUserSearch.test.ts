import { describe, it, expect } from 'bun:test';
import type { User } from '@oxy.so/core';
import { searchOxyUsers, type OxyUserSearchClient } from './oxyUserSearch';

function profile(username: string): User {
  return { id: `id-${username}`, username } as User;
}

function clientWith(search: OxyUserSearchClient['users']['search']): OxyUserSearchClient {
  return { users: { search } };
}

describe('searchOxyUsers', () => {
  it('maps profiles and reports the upstream total', async () => {
    const client = clientWith(async () => ({
      data: [profile('ada')],
      pagination: { total: 41 },
    }));

    const [users, total] = await searchOxyUsers('ada', 20, 0, { client });

    expect(users.map((user) => user.username)).toEqual(['ada']);
    expect(total).toBe(41);
  });

  it('falls back to the page length when the upstream sends no total', async () => {
    const client = clientWith(async () => ({ data: [profile('a'), profile('b')] }));

    const [users, total] = await searchOxyUsers('x', 20, 0, { client });

    expect(users).toHaveLength(2);
    expect(total).toBe(2);
  });

  it('answers no profiles, without waiting, when the lookup is slower than its deadline', async () => {
    const client = clientWith(
      () => new Promise((resolve) => setTimeout(() => resolve({ data: [profile('late')] }), 2000)),
    );

    const startedAt = Date.now();
    const result = await searchOxyUsers('love', 20, 0, { client, deadlineMs: 25 });

    expect(result).toEqual([[], 0]);
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  it('answers no profiles when the lookup fails', async () => {
    const client = clientWith(async () => {
      throw new Error('upstream down');
    });

    expect(await searchOxyUsers('x', 20, 0, { client })).toEqual([[], 0]);
  });
});
