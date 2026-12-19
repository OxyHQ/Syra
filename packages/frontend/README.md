# Syra web resources

[The listener](../../bloom/listener) owns screens and navigation. This workspace supplies the public assets, the source translations and the Pages worker. See [Bloom builds](../../bloom/README.md) for local and CI commands.

Add the route in `bloom/listener/app` and describe it in `seo/pages.ts`. Preserve canonical links, private page indexing restrictions and unknown path status codes. For indexable static pages, maintain the landing text and update date. Run `bun run build:bloom` to validate the actual output in addition to the unit tests here.
