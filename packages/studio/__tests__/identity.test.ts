/** @jest-environment node */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

test('Studio still supports its existing creator URLs', () => {
  const files = [
    'index',
    'live',
    'music',
    'music/album/new',
    'music/insights',
    'music/register',
    'music/upload',
    'podcasts/new',
    'podcasts/[id]/index',
    'podcasts/[id]/generate',
    'podcasts/[id]/upload',
    '+not-found',
  ];
  for (const name of files) expect(existsSync(resolve(__dirname, `../app/${name}.tsx`))).toBe(true);
});
