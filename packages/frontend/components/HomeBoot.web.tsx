import { HomeLanding } from '@/seo/HomeLanding';

/**
 * Whether this load was served the home page's text, which then stays on screen
 * until the app can draw it itself. A splash in between would wipe it.
 */
export const bootsIntoHomeLanding = window.location.pathname === '/';

export const HomeBoot = HomeLanding;
