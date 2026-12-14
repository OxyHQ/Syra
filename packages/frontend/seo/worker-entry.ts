/** Bundled into `dist/_worker.js` by `scripts/write-web-seo.mjs`, which defines the two constants. */
import { createWorker, type WebRoute } from './worker';

declare const SYRA_WEB_ROUTES: WebRoute[];
declare const SYRA_HOME_HTML: string;

export default createWorker(SYRA_WEB_ROUTES, SYRA_HOME_HTML);
