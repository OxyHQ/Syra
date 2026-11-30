import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
// @ts-expect-error: a plain .mjs script, untyped.
import { quotedNames } from '../../../scripts/generate-live-icon-font.mjs';
import { liveGlyphMap } from './liveGlyphMap';

// The live UI draws MaterialCommunityIcons from a subset of its own
// (scripts/generate-live-icon-font.mjs). These keep the subset honest: every
// glyph the sources name is in it at the full family's code point, and the
// font and map are the ones the generator wrote.
const require = createRequire(import.meta.url);
const ROOT = join(import.meta.dir, '..', '..', '..');
const manifest = JSON.parse(readFileSync(join(import.meta.dir, 'liveIconSubset.json'), 'utf8'));
const fullMap: Record<
  string,
  number
> = require('@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialCommunityIcons.json');
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

describe('live icon subset', () => {
  test('holds exactly the glyphs the live sources name, at the full font code points', () => {
    const named = Object.keys(fullMap)
      .filter((name) => (quotedNames() as Set<string>).has(name))
      .sort();
    expect(Object.keys(liveGlyphMap).sort()).toEqual(named);
    expect(manifest.names).toEqual(named);
    for (const [name, code] of Object.entries(liveGlyphMap)) expect(code).toBe(fullMap[name]!);
    // The scan sees the glyphs: a few the live UI certainly draws.
    for (const name of ['microphone', 'microphone-off', 'broadcast', 'account-voice', 'close'])
      expect(named).toContain(name);
  }, 30_000); // Generous: bun's first file load is slow on a loaded machine.

  test('the font and the map are the ones the generator wrote', () => {
    const font = join(ROOT, manifest.font);
    expect(statSync(font).size).toBe(manifest.bytes);
    expect(sha256(font)).toBe(manifest.sha256);
    expect(sha256(join(import.meta.dir, 'liveGlyphMap.ts'))).toBe(manifest.glyphMapSha256);
    expect(manifest.fontFamily).toBe('SyraLiveMaterialCommunityIcons');
    expect(readFileSync(join(import.meta.dir, 'MaterialCommunityIcons.tsx'), 'utf8')).toContain(
      `'${manifest.fontFamily}'`,
    );
  });

  test('is generated from the installed @expo/vector-icons', () => {
    expect(manifest.sourcePackageVersion).toBe(require('@expo/vector-icons/package.json').version);
  });
});
