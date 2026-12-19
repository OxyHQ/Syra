# Listener layout in BloomUI

[ListenerShell.bloom](listener/ListenerShell.bloom) is the layout request. Syra calls the declarative [AppShell](https://github.com/OxyHQ/Bloom/blob/d62ea67e7194182340abd7fee33b03c2efc59826/ui/Sources/AppShell/AppShell.bloom#L146-L205) in BloomUI, using the module that ships with `@oxy.so/bloom-language-compiler` 2.8.0. The installed file matches Git blob `109e1d4734ede3cc7ad21bd77ec3ae8038cf19ea`. [ADR 0008](https://github.com/OxyHQ/Bloom/blob/d62ea67e7194182340abd7fee33b03c2efc59826/docs/adr/0008-app-shell.md) describes how Bloom composes the layout. [Mention](https://github.com/OxyHQ/Mention/blob/d1077ec61d851117e8b05168164b704d6d579f1f/packages/frontend/components/Shell/Shell.bloom#L620-L676) shows the slot integration.

## What composes the app

Syra supplies `AppShell(style: .docked, scroll: .bounded, …)` with the following views.

| Slot | Listener input | BloomUI's result |
| --- | --- | --- |
| `sidebar` | `Sidebar` with `SidebarState`, `SidebarLogo` and `SidebarNavItem` | Expanded or collapsed column from 1024 CSS pixels |
| `main` | `NavigationStack` with the original per-account route screens | A retained panel filling the remaining space |
| `bar` | `BottomBar` with five `Tab` destinations | Compact navigation below 1024 pixels |
| `context` | The active playback order when requested on a wide display | A side panel with its own scrolling and toolbar |
| `footer` | Room controls and the persistent player, with `footerBar: false` | A strip held above the compact bar, with content clearance |

Android 35 exposed a conflict between the shell footer and the app tabs. [Bloom's Android toolbar](https://github.com/OxyHQ/Bloom/blob/d62ea67/runtime/android/so/oxy/bloom/ui/BottomToolbar.kt#L275-L287) resolves an owned toolbar in place of the tabs. The Android panel reserves the space for the same player and `BottomBar` below its flexible stack. The shell still owns the docked sidebar and the wide queue. The web keeps the separate footer and bar slots. The Android guest fixture checks that Search, Library and Podcasts remain accessible and that the player can skip between local episodes.

Bloom's `TopToolbar` coordinates Back, titles and account actions. `MediaShelf`, `MediaShelfHeader`, `MediaCard`, `mediaCardWidth`, `ResumeBar`, `Grid`, `Search`, `TileRow`, `ActionTile`, `Skeleton` and `EmptyState` lay out the catalogue. `MiniPlayer` and `Slider` control the same `Playback.shared` instance. The saved queue remains a separate editable route. Studio keeps its own layout.

The composition happens when BloomUI evaluates those slots. It builds the rows, panel frames, retained navigation, bottom toolbar and breakpoint variants. The compiler emits the DOM app and Android Compose code. The route declarations and slot inputs are authored here. I found no separate prompt-to-layout command or service in the tools, the published CLI, the Bloom instructions or the OxyHQ repository search. Bloom's chat composer modules serve message input. No source or design assets were submitted to a design service.

## Reproduce the visual checks

From the repository root, use the pinned Bun version and Chromium shell.

```sh
bun install --frozen-lockfile
bun run check:bloom
bun bloom/toolchain/node_modules/playwright-core/cli.js install --only-shell chromium
SYRA_CAPTURES=/tmp/syra-listener bun run smoke:bloom
```

The [browser regression](toolchain/listener.mjs) opens the built listener through its SEO worker and the shared [offline harness](toolchain/fixtures.mjs). It blocks service workers and sockets, intercepts all requests and supplies an ephemeral session, original geometric covers and finite test audio. The catalogue exercises Home, Search, Library, an album, the player and the queue. It also exercises keyboard seeking, empty results, retry and a 1023 to 1024 resize while checking that the original media element keeps playing. The capture variable only saves local screenshots.

For the baseline, build `b97d0130fda8909eb3b3c06ff7be20435b6c10f8` and run the same fixture with the two listener widths through the first player capture per width. The original listener has no sidebar or context panel. The [Music user guide](https://support.apple.com/guide/music/welcome/mac) informed the visual hierarchy. All imagery in the captures comes from Syra or the synthetic fixture.
