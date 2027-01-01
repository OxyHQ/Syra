/** Exercise the generated Pages HTML and Expo bundles without a live account or API. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';

const targets = process.argv.slice(2);
assert.ok(targets.length && targets.every((name) => ['frontend', 'studio'].includes(name)));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  for (const app of targets) {
    const listener = app === 'frontend';
    const dist = resolve('packages', app, 'dist');
    const origin = listener ? 'https://syra.fm' : 'https://studio.syra.fm';
    const shell = readFileSync(resolve(dist, 'index.html'), 'utf8');
    const worker = listener ? (await import(resolve(dist, '_worker.js'))).default : null;
    const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.routeWebSocket('**/*', (socket) => socket.close());
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.isNavigationRequest()) {
        if (!worker) return route.fulfill({ contentType: 'text/html', body: shell });
        const html = await worker.fetch(new Request(url), {
          ASSETS: {
            fetch: () => new Response(shell, { headers: { 'Content-Type': 'text/html' } }),
          },
        });
        return route.fulfill({
          status: html.status,
          contentType: 'text/html',
          body: await html.text(),
        });
      }
      const file = resolve(dist, `.${decodeURIComponent(url.pathname)}`);
      if (!file.startsWith(dist + sep) || !existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 850 });
      const path = width === 1440 ? '/' : listener ? '/search?q=podcasts' : '/music';
      const response = await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
      assert.equal(response?.status(), 200);
      await page.locator('#root [role=button]:visible, #root button:visible').first().waitFor();
      if (!listener)
        await page.getByText('Sign in with your Oxy account', { exact: false }).waitFor();
      if (listener && width === 390) {
        const input = page.locator('#root input:visible').first();
        await input.waitFor();
        assert.equal(await input.inputValue(), 'podcasts');
        await input.fill('  Jazz & blues  ');
        assert.equal(new URL(page.url()).searchParams.get('q'), 'podcasts');
        await input.press('Enter');
        await page.waitForURL((url) => url.searchParams.get('q') === 'Jazz & blues');
      }
      assert.deepEqual(errors, []);
      console.log(app, path, width, 'ready');
    }
    await page.close();
  }
} finally {
  await browser.close();
}
