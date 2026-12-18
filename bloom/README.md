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
| `bun run smoke:bloom` | After the web build use the pinned Playwright Chromium shell or set `CHROMIUM_PATH` to a local executable. Exercise the web apps with isolated fixtures. |
| `bun run check:bloom` | Run shared tests, web builds, worker tests and Android generation. The browser check runs separately. |

To develop locally run `bun run setup:bloom` and `bun run build:sdk`, then from `bloom/listener` or `bloom/studio` run `../toolchain/node_modules/.bin/bloom dev web`. Debug clients expect Syra on localhost port 4120. Use the isolated browser harness for uploads and library edits. Release exports use the public service. Do not run the SDK build while the main workspace check is reading its generated types.

Web artifacts are in each app's `.bloom/dist/web`. Serve the listener through its generated `_worker.js` with a Pages assets binding to exercise route status, canonical links and the sitemap. The fallback document alone has no server metadata. The generated Gradle projects are in `.bloom/native/android`.

## Pull request checks

[Bloom clients](../.github/workflows/bloom-clients.yml) runs independently of Quality. The web job installs the Chromium shell pinned by Playwright with `bun bloom/toolchain/node_modules/playwright-core/cli.js install --only-shell chromium`. Its checks exercise the release entry points at mobile width with fresh guest and returning-device contexts. Playwright handles all HTTP requests in process, blocks service workers and closes sockets. A generated session and in-memory state let the client load, write, reload and sign out. No fixture branch ships in either app.

- Check transport controls, deep links, Spanish labels, the account fallback, signed stream selection, history, progress and resume on both the episode and library screens.
- Check likes, rejected writes, playlist editing permissions and seeking from timed lyrics. Move and remove repeated queue entries while the selected song keeps playing. Cancel and confirm clearing the queue.
- Check episode chapters and transcript links. Fetch the publisher file only on demand with no Oxy token or cookies. Exercise refusals and partial updates to profile privacy, then reload the theme and language preferences.
- Select local WAV files through the document picker. Verify the storage request bytes, absence of account credentials, refusal without finalization, playback from the private locker and Studio's track and episode destinations.
- Check podcast visibility, credits, categories and episode numbering. Invalid episode numbers must stop before storage. Open a show as its owner and exercise deletion, cancellation and refusal using in-memory responses. Check direct links on other accounts, mirrored feeds and removed shows.
- Register a test artist, create an EP and open Insights. Check the multipart covers, genre and label fields, album ownership and the disabled artist gate both on entry and immediately before presign.
- Create a private podcast and request its first generated episode. Check required fields, format, progress refresh and a reload without a second submission. Neither generation nor media processing runs in the fixture.
- The Android jobs use JDK 17, Gradle 9.4.1, Android 37 and Build Tools 37.0.0. Run `../toolchain/node_modules/.bin/bloom build android` from either client after setup. This assembles an arm64 development APK in `.bloom/dist/android/`. The runner uses its disposable debug signing key. CI verifies each signature, launcher and development package ID with Android SDK tools. No release keys or app store credentials are used. The APK stays on the runner.

Both sites use [the existing size limits](../performance-budgets.json). The check counts all browser scripts against the initial JS limits, including lazy chunks. It measures fonts, other assets and locale JSON separately. Oxy supplies English in every language. Web registers the shared Oxy English catalog once and removes a lazy string only when both Oxy and Bloom supply the same English value. The English copy counts toward both script and locale totals. The startup catalogs, English parts and native catalogs stay intact.

## Release review and rollback

1. Keep Expo as the default for web, Android and iOS. Require green Quality and Bloom clients on the intended revision. Compare screenshots, keyboard and screen reader operation, translations, deep links and signed-in data across both web apps in an isolated staging environment. Verify real service contracts there with dedicated QA data, including token renewal and switching, conflicting edits, signed HLS, uploads and LiveKit. Never use production accounts for this check.
2. Close the remaining media handoff, casting, host and guest credits, advanced settings and moderation gaps. Run a multi-device room test for requests, demotion, reconnects and revoking microphone access. CI exercises the role rules without making any LiveKit connection. Test Android release signing, app updates, links, interruptions, background playback, remote controls and upload recovery on devices. Keep iOS on Expo until the Oxy modules support it and device QA passes.
3. Request a separate release change. Retain the last working Expo builds, worker, assets and redirects with their revision IDs. Preview each complete web artifact. Compare status codes, canonical links, login, audio start and seek, library writes and upload finalization with Expo. Switch the listener and Studio separately with a limited audience first. Review playback failures, authentication failures, duplicate writes, crashes and page weight before expanding. Stage Android independently through its release channel.
4. On regressions, stop expansion. Restore the previous Expo web deployment as a unit including its worker and redirects. Halt the Android rollout and use the prior Expo code in a higher-versioned build if already installed. Keep user sessions and server data intact. Recheck deep links, resume and library reads. Reconcile pending uploads and generation jobs by ID before any retry. No schema change is involved.
