# Lint and format details

Moved from the root `AGENTS.md` on 2026-11-11 without rule changes.

Biome 2.6.11 (root `biome.jsonc`, extending `@oxy.so/doctor/biome`) formats and lints every package. `bun run lint` (read-only, part of `bun run check`, which is what CI runs) is `biome check .` and also runs `expo lint` in frontend and studio, whose `eslint.config.js` keeps ONLY what Biome lacks (eslint-plugin-expo's `EXPO_PUBLIC_*` rules, the React Compiler rules). The frontend's `sonner`/`sonner-native` ban is Biome's `noRestrictedImports`. `bun run lint:fix` / `bun run format` write. The commands are the Oxy standard ([standards](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/standards.md)); Biome's conventions and traps are in [lint and format](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/lint-and-format.md).
