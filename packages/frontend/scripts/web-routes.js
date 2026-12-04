/**
 * The web app's routes, as Expo Router itself derives them from `app/`: the
 * manifest builder its CLI and server use, over the same file listing.
 */
const { readdirSync } = require('node:fs');
const { createRoutesManifest } = require('@expo/router-server/build/routes-manifest');

function readWebRoutes(appDirectory) {
  const files = readdirSync(appDirectory, { recursive: true })
    .map((file) => String(file).replaceAll('\\', '/'))
    .filter((file) => /\.(?:ts|tsx|js|jsx)$/.test(file))
    .map((file) => `./${file}`);
  // `htmlRoutes` leaves out `+not-found`, whose matcher accepts every path.
  return createRoutesManifest(files, {}).htmlRoutes.map(({ page, namedRegex }) => ({
    pattern: page.replace(/\/index$/, '') || '/',
    regex: namedRegex,
  }));
}

module.exports = { readWebRoutes };
