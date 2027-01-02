import {
  LIBRARY_SIDEBAR_COLLAPSED_WIDTH,
  LIBRARY_SIDEBAR_MAX_WIDTH,
  LIBRARY_SIDEBAR_MIN_WIDTH,
  librarySidebarWidth,
} from '../layout';

describe('librarySidebarWidth', () => {
  it('is the icon rail, whatever the window, when collapsed', () => {
    for (const width of [360, 768, 1024, 1280, 2560]) {
      expect(librarySidebarWidth(width, false)).toBe(LIBRARY_SIDEBAR_COLLAPSED_WIDTH);
    }
  });

  it('no longer takes ~40% of a 768px tablet', () => {
    const width = librarySidebarWidth(768, true);
    expect(width).toBe(LIBRARY_SIDEBAR_MIN_WIDTH);
    expect(width / 768).toBeLessThan(0.3);
  });

  it('grows with the window between the bounds', () => {
    expect(librarySidebarWidth(1024, true)).toBe(287);
    expect(librarySidebarWidth(1100, true)).toBeGreaterThan(librarySidebarWidth(1024, true));
  });

  it('is the full 320 on desktop, as before', () => {
    expect(librarySidebarWidth(1280, true)).toBe(LIBRARY_SIDEBAR_MAX_WIDTH);
    expect(librarySidebarWidth(1920, true)).toBe(LIBRARY_SIDEBAR_MAX_WIDTH);
  });
});
