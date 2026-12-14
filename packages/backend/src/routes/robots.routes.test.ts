import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { CRAWLER_POLICY } from '@syra/shared-types/crawler-policy';
import express from 'express';
import robotsRoutes from './robots.routes';

let server: Server;
let baseURL: string;

beforeAll(async () => {
  const app = express();
  app.use(robotsRoutes);
  server = await new Promise<Server>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing listener');
  baseURL = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
});

/** The user agents of the groups that are turned away. */
const blocked = (robots: string) =>
  robots
    .split(/\n\s*\n/)
    .filter((group) => /^Disallow: \/$/m.test(group))
    .flatMap((group) => [...group.matchAll(/^User-agent: (.+)$/gm)].map((match) => match[1]));

describe('GET /robots.txt', () => {
  it.each(['GET', 'HEAD'])('answers %s with 200 plain text to anyone', async (method) => {
    const response = await fetch(`${baseURL}/robots.txt`, { method });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(await response.text()).toBe(method === 'HEAD' ? '' : CRAWLER_POLICY);
  });

  it('states the content signals and turns away training crawlers only', () => {
    expect(CRAWLER_POLICY).toContain(
      'User-agent: *\nContent-Signal: search=yes,ai-train=no,use=reference\nAllow: /\n',
    );
    expect(CRAWLER_POLICY).toMatch(/^User-agent: Google-Extended\nAllow: \/$/m);
    expect(CRAWLER_POLICY).not.toMatch(/Baiduspider|PetalBot/);
    expect(blocked(CRAWLER_POLICY)).toEqual(expect.arrayContaining(['GPTBot', 'ClaudeBot']));
    expect(blocked(CRAWLER_POLICY)).not.toContain('Google-Extended');
  });

  // Order, which no type holds: behind the rate limit or the auth router a
  // crawler would be throttled or answered 401.
  it('is mounted in server.ts ahead of the rate limit and every API router', () => {
    const source = readFileSync(join(__dirname, '../../server.ts'), 'utf8');
    const at = (needle: string) => {
      const index = source.indexOf(needle);
      expect(index).toBeGreaterThan(-1);
      return index;
    };
    expect(at('app.use(robotsRoutes);')).toBeLessThan(at('app.use(createOxyRateLimit('));
    expect(at('app.use(robotsRoutes);')).toBeLessThan(at("app.use('/api'"));
  });
});
