# Changelog

## 0.2.1 (2026-12-18)

- An empty catalog now says so and suggests refreshing, instead of showing a blank list; a filter with no matches keeps its own message.
- Row action names include the agent name, so Add, Update, Remove and Repo are clear one by one.
- A row action in flight visibly says Adding…, Updating… or Removing… while its buttons wait.
- The search placeholder uses the theme's muted colour so it reads clearly in both modes.
- A failed page update is written to the plugin log instead of being dropped.

## 0.2.0 (2026-12-17)

- Runs as a web plugin for kagan 0.27.0: the ACP Registry page is an HTML page in the center, themed from the Workbench, keyboard reachable, and driven by `kg ui`.
- The entry uses kagan's ES module job loop (`kagan/jobs`) with no native UI imports.
- Commands, CLI (`kg acp-registry list|add|remove`), caching, icon validation and program save/remove behaviour stay the same.

## 0.1.2

### Fixed
- Use `InputState(...)` and `new Input(...)` from `gpui-component` so the search bar renders cleanly instead of showing `Failed to render KgInput`.

## 0.1.1

- Fix `cannot read property 'get' of undefined` on live registry fetches when `response.headers` is a plain object.
- Redesign the ACP Registry page to match kagan's native page layout: centered 760px column, calm header with installed counts, `Installed` filter chip, hairline-separated horizontal agent rows with quiet typography, right-aligned secondary/ghost actions with per-row loading state, and status pills only for installed/built-in/updateable agents.

## 0.1.0

- Initial release for kagan `>=0.24.0`.
- Browses and live-searches the Agent Client Protocol registry (`cdn.agentclientprotocol.com`) with runner filter chips (`npx`, `uvx`, `binary`) and 24-hour stale-while-revalidate caching.
- Adds, updates, and removes ACP agents via `kagan/programs` with validated local SVG icons.
- Adds `kg acp-registry list|add|remove` CLI commands.
