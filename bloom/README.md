# Syra and Studio

The two applications live in [listener](listener) and [studio](studio). They share [SyraKit](shared). Bloom compiles the browser clients and generates Kotlin and Compose for Android. The public SDK keeps its existing platform exports for other consumers. The clients do not mount a React host or require an OTA update service.

## Develop and verify

Use the Bun version in the root package manifest. From the repository root run

```sh
bun install --frozen-lockfile
bun run dev:frontend
# In another terminal
bun run dev:studio
```

The development hosts use the debug identity. Keep release identity and origins in each app manifest. Only the public application identifier belongs there. Credentials stay off disk.

```sh
bun run typecheck
bun run check:bloom
bun bloom/toolchain/node_modules/playwright-core/cli.js install --only-shell chromium
bun run smoke:bloom
bun run check:web-bundle-budget
```

The pinned compiler ships BloomUI. The Bun patch in `toolchain/patches` lets its MiniPlayer title shrink so a long episode name cannot displace Pause or Next. Drop this patch when the upstream component fixes the issue and the narrow playback test still passes. The web build excludes the optional Cloudflare analytics script from Bloom 2.8.0's startup retry logic. Keep the failed-entry and blocked-beacon tests when upgrading.

The isolated toolchain installs from its own lock. Setup generates the home copy and the subset of strings used by the clients from the listener SEO and translation sources. Commit both locale directories and HomeAbout.bloom with their sources so the signing job can build from a clean checkout. CI checks for drift. The browser suite uses synthetic accounts and intercepts requests. Keep live services out of these tests.

## Web cutover checklist

Publish the compiled outputs under each app's `.bloom/dist/web` to the existing syra and syra-studio projects only through reviewed Pages workflows. Check identity, routes, builds, budgets and browser interactions first. The listener uses its SEO worker. Studio is private to search engines. The retirement worker at /sw.js unregisters itself without clearing user storage.

Before merging, record the last healthy deployment IDs for both projects. Review the browser suite, Android jobs and Quality gate for the exact revision. Check sign-in return URLs, playback across navigation, the library and creator uploads in an approved test environment. After publication check both home pages, a direct track link, the sitemap, unknown paths and sign-in return. If either site regresses, restore the previous healthy deployment in each affected Pages project, then revert the merge on main through a reviewed PR. Keep database and API versions unchanged. Confirm the same links and playback again.

## Native release

PR CI builds both development APKs and checks signatures, package names and launchers. Each successful Android job retains the verified APK and its SHA-256 checksum in a GitHub Actions artifact for seven days. Use the archive for the intended head revision. These are development packages with the `.dev` suffix and a disposable signing key. Do not install them as store upgrades. Generation alone is insufficient. Verify the signed upgrade, deep links, auth return, audio focus, background playback and uploads on devices before a store rollout. Start with a build only, then use an internal track. Halt rollout on a regression and ship a fixed build with a higher version code. Store distribution is independent of Pages.

The pinned OxyCore host supports Android and web. There is no supported iOS build in this tree. Existing App Store installations are unchanged. An iOS replacement needs a compatible host, signing and device verification.
