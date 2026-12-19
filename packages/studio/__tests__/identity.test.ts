import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
const root = resolve(import.meta.dir, '../../..');
const read = (file: string) => JSON.parse(readFileSync(resolve(root, file), 'utf8'));
for (const [app, pkg, id] of [
  ['listener', 'frontend', 'fm.syra.app'],
  ['studio', 'studio', 'fm.syra.studio'],
]) {
  test(`${app} uses the production Android identity and the Oxy certificate`, () => {
    const manifest = read(`bloom/${app}/bloom.json`);
    expect(manifest.app.id).toBe(id);
    const links = read(`packages/${pkg}/public/.well-known/assetlinks.json`);
    expect(
      links.map((entry: { target: { package_name: string } }) => entry.target.package_name),
    ).toEqual([id]);
    expect(links[0].target.sha256_cert_fingerprints).toContain(
      'B8:AB:37:46:46:6C:E4:56:9D:7A:6A:0F:FA:1E:ED:91:BC:37:51:74:D5:03:61:39:87:CA:09:CB:33:D6:A5:8D',
    );
  });
}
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
  for (const name of files)
    expect(readFileSync(resolve(root, `bloom/studio/app/${name}.bloom`), 'utf8')).toContain('View');
});
