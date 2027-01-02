# Syra Documentation

Documentation for the Syra music streaming platform.

## Documentation Index

### Theming System

- **[Theme Quick Reference](./THEME_QUICK_REFERENCE.md)** — Quick reference for theming with Bloom; styles are React Native styles over Bloom colour tokens (`createTokenStyles` from `@oxy.so/bloom/theme`), no `className`.
- **[Theming Troubleshooting](./THEMING_TROUBLESHOOTING.md)** — Common issues and solutions.

### Performance

- **[Performance Guide](./PERFORMANCE_GUIDE.md)** — Performance optimization guide.

- **[First-party SDK transport](./first-party-sdk.md)** — own session transport and pending release/adoption.

### Podcasts and agents

- **[Generated episodes](./podcast-generation.md)** — a creator or an agent asks Syra to write and voice an episode of their show.
- **[MCP server](./mcp.md)** — `https://api.syra.fm/mcp`: Syra's tools for any MCP client, signed in with Oxy.
- **[AI routing](./ai-routing.md)** — how Syra reaches inference: Kaana's SDK over its Oxy workload.

### Live rooms

- **[Radio rooms](./radio-rooms.md)** — an official station's stream in a Live Room: how the audio travels, the admin, owner and "Retirar" flows, and category/language on rooms.

### Runbooks

- **[User uploads deploy](./runbooks/user-uploads-deploy.md)** — ordered one-time production steps for the user-upload feature; the order is not interchangeable.

### Compliance

- **[Compliance](./compliance/)** — Legal and compliance documentation.

### Superpowers

- **[Superpowers](./superpowers/)** — Platform feature documentation.

## Related

- [Main README](../README.md)
- [Backend README](../packages/backend/README.md)
- [Frontend README](../packages/frontend/README.md)
- [AGENTS.md](../AGENTS.md) — Agent and deployment configuration.
