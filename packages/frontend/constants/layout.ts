/**
 * Shared layout dimensions used across the app shell and screens.
 *
 * Single source of truth so screens that need to clear chrome (e.g. the
 * library FAB clearing the player bar) stay in sync with the layout itself
 * instead of re-guessing the value. Mirrors `TOP_BAR_HEIGHT` in
 * `components/TopBar.tsx`.
 */

/**
 * Height (px) of the bottom player bar. Built from its padding-based sizing
 * (4px progress + 16px top + 56px content + 16px bottom). On desktop it sits
 * in normal flow below the panels; on mobile it floats above the bottom nav.
 */
export const PLAYER_BAR_HEIGHT = 92;

/** Width (px) of the Your Library rail when collapsed to icons. */
export const LIBRARY_SIDEBAR_COLLAPSED_WIDTH = 72;

/** Widest the expanded Your Library sidebar gets (reached at 1143px and up). */
export const LIBRARY_SIDEBAR_MAX_WIDTH = 320;

/** Narrowest it gets: enough for the filter chips to wrap to two rows and a search field. */
export const LIBRARY_SIDEBAR_MIN_WIDTH = 224;

/** Share of the window the expanded sidebar may take between those two bounds. */
const LIBRARY_SIDEBAR_WINDOW_SHARE = 0.28;

/**
 * Width (px) of the Your Library sidebar for a window `windowWidth` px wide.
 *
 * A fixed 320 took 42% of a 768px tablet, most of it an empty column for a
 * signed-out visitor, and left the page a 400px strip. It now scales with the
 * window — 224 at 768, 287 at 1024, 320 from 1143 — so the page keeps its
 * share on narrow layouts and desktop is unchanged.
 */
export function librarySidebarWidth(windowWidth: number, expanded: boolean): number {
  if (!expanded) return LIBRARY_SIDEBAR_COLLAPSED_WIDTH;
  const scaled = Math.round(windowWidth * LIBRARY_SIDEBAR_WINDOW_SHARE);
  return Math.min(LIBRARY_SIDEBAR_MAX_WIDTH, Math.max(LIBRARY_SIDEBAR_MIN_WIDTH, scaled));
}

/**
 * Height (px) of the mobile bottom navigation, above the device's bottom inset.
 * The floating mobile player bar sits exactly this far above the screen edge.
 */
export const MOBILE_BOTTOM_NAV_HEIGHT = 68;
