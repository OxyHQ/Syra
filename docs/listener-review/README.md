# Archived listener review

These are browser screenshots of the compiled app and its SEO worker. The same offline session, records and audio were used on [main at b97d013](https://github.com/OxyHQ/Syra/commit/b97d0130fda8909eb3b3c06ff7be20435b6c10f8) and on the review branch. The covers are original test graphics. They do not ship in the catalogue.

The earlier mobile client is on the left and the new client is on the right. The earlier desktop client is above the new one. Open each image at its original size to inspect the controls.

| Screen | Mobile, 390 × 844 | Desktop, 1440 × 930 |
| --- | --- | --- |
| Home | [Compare](390-home.webp) | [Compare](1440-home.webp) |
| Search | [Compare](390-search.webp) | [Compare](1440-search.webp) |
| Library | [Compare](390-library.webp) | [Compare](1440-library.webp) |
| Album | [Compare](390-album.webp) | [Compare](1440-album.webp) |
| Player | [Compare](390-player.webp) | [Compare](1440-player.webp) |

## Home

![Home and editorial shelves before and after on desktop](1440-home.webp)

![Home before and after on mobile](390-home.webp)

## Playback across routes

The first two shots show the active listening order on desktop and the same mobile player after leaving the album. The test checks that the original media element is connected, unmuted and advancing. The saved queue editor remains at `/library/queue`.

![Desktop player with context queue](1440-queue.jpg)

![Returning to Home on mobile without stopping playback](390-navigating.jpg)

## Responsive navigation

At 1023 CSS pixels the compact bar sits at the foot of the window. At 1024 the sidebar docks and the player gains its queue and playback mode controls.

![The active player while the shell crosses the breakpoint](breakpoint.webp)

See the [BloomUI slot declarations and local reproduction instructions](https://github.com/OxyHQ/Syra/blob/c0cb496db67e096a088ab5d3c37f1a9bdd0faa0f/bloom/LISTENER.md).
