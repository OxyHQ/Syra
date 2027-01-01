/**
 * syra.fm's Pages worker. The site is a single-page app, so without it every
 * URL answers 200 with the same shell. It answers an app route with that
 * route's own HTML, an existing file with the file, and anything else (an
 * unknown page, a missing file) with a real 404 whose body is still the shell,
 * so the app renders its `+not-found` screen.
 */
import { renderDocument } from './document';
import { NOT_FOUND_PAGE, PAGES } from './pages';

/** One route of Expo Router's manifest (`scripts/web-routes.js`). */
export interface WebRoute {
  /** Expo Router's path pattern, e.g. `/album/[id]`. */
  pattern: string;
  /** The manifest's matcher for the URL path. */
  regex: string;
}

export interface WorkerEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}

/**
 * Pages answers a path it has no file for with `index.html`, the export's only
 * HTML page (`scripts/write-web-seo.mjs` refuses a second one).
 */
const isShellFallback = (asset: Response) =>
  asset.status === 200 && (asset.headers.get('content-type') ?? '').startsWith('text/html');

export function createWorker(routes: WebRoute[], homeHtml: string) {
  const matchers = routes.map(({ pattern, regex }) => ({ pattern, regex: new RegExp(regex) }));

  return {
    async fetch(request: Request, env: WorkerEnv): Promise<Response> {
      if (request.method !== 'GET' && request.method !== 'HEAD') return env.ASSETS.fetch(request);

      const { pathname } = new URL(request.url);
      if (pathname === '/_sitemap' || pathname === '/_sitemap/') {
        return Response.redirect(new URL('/sitemap.xml', request.url).href, 308);
      }
      const route = matchers.find(({ regex }) => regex.test(pathname));
      if (!route) {
        const asset = await env.ASSETS.fetch(request);
        if (!isShellFallback(asset)) return asset;
      }

      // Asked for without the visitor's conditional headers: every route needs the body.
      const shell = await env.ASSETS.fetch(new Request(new URL('/', request.url)));
      if (!shell.ok) return shell;

      const page = route ? (PAGES[route.pattern] ?? PAGES['/']) : NOT_FOUND_PAGE;
      const html = renderDocument(await shell.text(), page, route ? pathname : null, homeHtml);

      const headers = new Headers(shell.headers);
      // The shell's validators describe the file, not this rendering of it.
      headers.delete('etag');
      headers.delete('content-length');
      headers.set('content-type', 'text/html; charset=utf-8');
      headers.set('cache-control', route ? 'public, max-age=0, must-revalidate' : 'no-store');

      return new Response(request.method === 'HEAD' ? null : html, {
        status: route ? 200 : 404,
        headers,
      });
    },
  };
}
