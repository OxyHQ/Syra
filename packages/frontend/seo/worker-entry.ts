/** Bundled into `dist/_worker.js` by `scripts/write-web-seo.mjs`, which defines the routes. */
import { createWorker, type WebRoute } from './worker';

declare const SYRA_WEB_ROUTES: WebRoute[];

export default createWorker(SYRA_WEB_ROUTES);
