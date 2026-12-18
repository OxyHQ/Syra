# Syra on Bloom

The listener and Studio are Bloom language apps. Their file routes mirror the public URLs in `packages/frontend` and `packages/studio`. The Expo builds remain the release targets during validation. This directory does not change a deployment, database or signing configuration.

## Run from the repository root

Use the repository's pinned Bun and run `bun install --frozen-lockfile` first.

| Command | Result |
| --- | --- |
| `bun run setup:bloom` | Install the locked compiler and Oxy modules separately from the React workspace and derive HomeAbout from the existing SEO content. |
| `bun run test:bloom` | Run SyraKit tests with the Bloom compiler. |
| `bun run build:bloom` | Build the SDK and both release sites, compare routes, produce the listener Pages worker and run its response tests. |
| `bun run generate:bloom:android` | Generate both Gradle projects. This does not compile, sign or install APKs. |
| `bun run smoke:bloom` | After the web build, set `CHROMIUM_PATH` to the local Chromium executable. Playwright checks mobile navigation, playback, search, the guest account gate, Live and Studio with local responses. |
| `bun run check:bloom` | Run shared tests, web builds, worker tests and Android generation. The browser check runs separately. |

To develop locally run `bun run setup:bloom` and `bun run build:sdk`, then from `bloom/listener` or `bloom/studio` run `../toolchain/node_modules/.bin/bloom dev web`. Debug clients expect Syra on localhost port 4120. Keep test uploads and library edits on a test account and server. Release exports use the public service. Do not run the SDK build while the main workspace check is reading its generated types.

Web artifacts are in each app's `.bloom/dist/web`. Serve the listener through its generated `_worker.js` with a Pages assets binding to exercise route status, canonical links and the sitemap. The fallback document alone has no server metadata. The generated Gradle projects are in `.bloom/native/android`.

## Review before switching release targets

- Compare the listener and Studio flows against the shipping apps, including signed-in writes, account switches, playlist permissions, settings, creator controls and moderation.
- Validate signed HLS playback, episode resume, background and remote controls, device handoff, live rooms and private uploads on real devices. The web upload binding uses the SDK. Android streams the selected document to signed storage.
- Check small and large screens, assistive technology, translations, deep links, app identity, release signing, iOS availability and platform budgets. Run both `bun run check` and `bun run check:bloom`. Keep the current release entry points until these checks pass.
