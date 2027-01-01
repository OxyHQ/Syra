# Syra listener

The listener runs on Expo Router with React Native and the React components in `@oxy.so/bloom`. Studio lives in [packages/studio](../studio).

From the repository root, run `bun install --frozen-lockfile`, `bun run build:sdk` and `bun run dev:frontend`. For a platform-specific session, run `bun run --cwd packages/frontend web`, `ios` or `android`.

## Web routes and verification

Add the route under `app` and describe it in `seo/pages.ts`. Preserve canonical links, private page indexing restrictions and unknown path status codes. Keep the landing text and update date current for each static indexable route.

Build the listener with `bun run build:frontend` and check its size with `bun run check:web-bundle-budget`. The export includes the Pages worker in `packages/frontend/dist/_worker.js`. Build the creator site with `bun run build:studio`.

Run `bunx --no-install playwright-core install --only-shell chromium` and `node scripts/smoke-expo-web.mjs frontend studio` to check both web exports offline in Chromium. Each deploy checks the production Oxy ID against the app's production EAS profile and verifies that the commit remains current on main.

## Releases

CI builds development APKs with disposable debug keys. For a release, review the Android application ID, app version and signing identity. Use the manual Android release workflow and select the app. The default track skips Play upload.

Record the last healthy Pages deployment IDs for both sites before rollout. A Pages rollback restores just the affected site. It leaves mobile installations and server state unchanged.
