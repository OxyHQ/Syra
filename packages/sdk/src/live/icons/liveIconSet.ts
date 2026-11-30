// The SUBPATH, never the `@expo/vector-icons` barrel: the barrel re-exports every
// icon family, so one glyph through it drags every family's font into a web bundle.
import createIconSet from '@expo/vector-icons/createIconSet';
import font from './SyraLiveMaterialCommunityIcons.ttf';
import { liveGlyphMap } from './liveGlyphMap';

/**
 * MaterialCommunityIcons cut to the glyphs the live-rooms UI draws
 * (`scripts/generate-live-icon-font.mjs`): the same outlines at the same code
 * points, in an 11 KB font and a 67-entry map instead of the full family's
 * 1.3 MB font and 182 KB map, which `@expo/vector-icons/MaterialCommunityIcons`
 * puts in every app. A name outside the subset does not typecheck.
 *
 * Its own module so that an app which already ships the full family can resolve
 * this one file to `@expo/vector-icons/MaterialCommunityIcons` and carry one map,
 * not two (syra.fm does, in its metro.config.js). Every glyph here is at the
 * same code point there, so the live UI draws the same either way.
 */
const liveIconSet = createIconSet(liveGlyphMap, 'SyraLiveMaterialCommunityIcons', font);

export default liveIconSet;
