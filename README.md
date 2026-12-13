# ACP Registry

A [kagan](https://kagan.sh) plugin that browses the ACP agent registry and adds
agents as saved ACP programs, so they appear in New thread with **Run as: Chat**.

## Install

```bash
kg plugin install kagan-sh/acp-registry
```

Approve these powers:

| Power | Why |
| --- | --- |
| Talks to cdn.agentclientprotocol.com (GET) | Fetches the agent catalog and icons. |
| Lists your programs, saves new program lines, and asks to remove saved programs | Shows which agents are already installed and adds the ones you pick. |
| Opens links in your browser | Opens an agent's repository page. |

No shell execution power: the plugin never runs anything. It only saves command
lines; kagan runs the one you start.

## Usage

| Step | Action |
| --- | --- |
| Browse agents | Run `ACP Registry: Browse agents` or open the ACP Registry page. |
| Refresh the list | Run `ACP Registry: Refresh agent list` (the list also refreshes itself after 24 hours). |
| Filter | Pick a runner chip (`npx`, `uvx`, `binary`) or type in the search field. |
| Add an agent | Click **Add**. Its icon is cached beside the catalog; without one the letter mark shows. |
| Update / remove | **Update** re-saves a changed command line; **Remove** asks you before deleting. |

For agents:

```bash
kg acp-registry list [--refresh]
kg acp-registry add <agent-id>
kg acp-registry remove <agent-id>
```

`list` prints tab-aligned `id`, `name`, `version`, `runner`, and `status`
(`built-in`, `added`, or `available`).

## How it works

- The catalog is `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`,
  cached at `${dataDir}/registry-cache.json` with a 24-hour stale-while-revalidate TTL.
- Distributions resolve in priority order: `npx` (`npx -y <package> …`) before
  `uvx` (`uvx <package> …`) before `binary` (already-on-PATH check, otherwise a
  repository link). Arguments are quoted so kagan reads each back as one token.
- Icons are fetched only when you add an agent, must come from the registry CDN
  over HTTPS, and must be small (≤ 64 KiB), inert SVGs — no scripts, no external
  fetches, no event attributes. They are cached at `${dataDir}/icons/<id>.svg`
  and re-validated by kagan on save. A bad icon falls back to saving without one.
- A saved agent whose runner (`npx` or `uvx`) is not installed shows a hint to
  install Node.js or `uv` first.

## Docs

- `kagan.json`: powers, commands, CLI, and the center `RegistryPanel`.
- `main.js`: job loop (commands, CLI) and the panel view.
- `lib/registry.js`: catalog parsing, distribution choice, command lines, status.
- `lib/svg.js`: icon URL and SVG validation.
- `lib/store.js`: cache and icon storage under the plugin data dir.

## Tests

```bash
npm test   # node --test test/*.test.js
```

## License

MIT
