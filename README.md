<h3 align="center">
  <img src="docs/assets/logo.svg" width="80" alt="ACP Registry" /><br />
  ACP Registry
</h3>

<p align="center">Browse and install ACP agents from the Agent Client Protocol registry in kagan</p>

<p align="center">
  <a href="#install">Install</a> · <a href="#usage">Guide</a> · <a href="https://kagan.sh">kagan.sh</a>
</p>

---

ACP Registry is a plugin for [kagan](https://kagan.sh). It browses the Agent Client Protocol registry and adds agents as saved ACP programs, so they appear in **New thread** with **Run as: Chat** and in the cross-provider model picker.

## Install

Run this command:

```bash
kg plugin install kagan-sh/acp-registry
```

This version needs kagan 0.27.0 or later.

Approve these powers:

| Power | Why |
| --- | --- |
| Talks to `cdn.agentclientprotocol.com` (`GET`) | Fetches the agent catalog and agent icons. |
| Lists your programs, saves new program lines, and asks to remove saved programs | Shows which agents are already installed and saves the ones you pick. |
| Opens links in your browser | Opens an agent's repository page. |

No shell execution power: the plugin never runs anything. It only saves command lines; kagan runs the one you start.

## Usage

| Step | Action |
| --- | --- |
| Browse agents | Run `ACP Registry: Browse agents` or open the **ACP Registry** page. |
| Refresh the list | Run `ACP Registry: Refresh agent list` (the list also refreshes itself after 24 hours). |
| Filter | Pick a runner chip (`npx`, `uvx`, `binary`) or type in the search field. |
| Add an agent | Click **Add**. Its icon is cached beside the catalog; without one the letter mark shows. |
| Update / remove | **Update** re-saves a changed command line; **Remove** asks you before deleting. |

## For agents

```bash
kg acp-registry list [--refresh]
kg acp-registry add <agent-id>
kg acp-registry remove <agent-id>
```

`list` prints tab-aligned `id`, `name`, `version`, `runner`, and `status` (`built-in`, `added`, or `available`).

## How it works

- The catalog is `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`, cached at `${dataDir}/registry-cache.json` with a 24-hour stale-while-revalidate TTL.
- Distributions resolve in priority order: `npx` (`npx -y <package> …`) before `uvx` (`uvx <package> …`) before `binary` (already-on-PATH check, otherwise a repository link). Arguments are quoted so kagan reads each back as one token.
- Icons are fetched only when you add an agent, must come from the registry CDN over HTTPS, and must be small (≤ 64 KiB), inert SVGs — no scripts, no external fetches, no event attributes. They are cached at `${dataDir}/icons/<id>.svg` and re-validated by kagan on save. A bad icon falls back to saving without one.
- A saved agent whose runner (`npx` or `uvx`) is not installed shows a hint to install Node.js or `uv` first.

## Verify

```bash
npm test
kg plugin check .
```

## Docs

- [Changelog](CHANGELOG.md)
- [Security](SECURITY.md)

## License

MIT
