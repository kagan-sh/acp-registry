# Security

Do not open a public issue for a security problem. Use GitHub's private report: **Security** → **Advisories** → **Report a vulnerability**.

## Powers

The plugin asks for these powers and no others:

- `GET` requests to `cdn.agentclientprotocol.com`.
- The `programs` area (`list`, `save`, and person-approved `remove`).
- Opening links in your browser (`openUrl`).

The plugin has no shell execution power (`powers.run` is absent). It never spawns processes, never reads your files or environment, and never reaches any host outside `cdn.agentclientprotocol.com`. kagan shows these powers on the install screen before you approve them.

## Icon and catalog validation

- Agent icons are fetched only when you add an agent, must come from `https://cdn.agentclientprotocol.com/`, and must be UTF-8 SVGs under 64 KiB with no `<script>`, `<foreignObject>`, `javascript:`, `data:text/html`, or inline `on*=` attributes.
- kagan re-validates every saved icon file before saving and before rendering.
- Removing a saved program always prompts for your approval in kagan.
