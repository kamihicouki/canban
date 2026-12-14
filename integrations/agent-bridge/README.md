# Local Canban agent bridge
This opt-in sidecar is distinct from the desktop `server/index.mjs` stdio MCP App.
It binds only to loopback and can be placed behind a named Cloudflare Tunnel and
an Access service-auth policy. Do not tunnel the desktop MCP server or database.
The HTTP server exposes only `POST /mcp` and `GET /v1/cards`, with bearer
authentication. Only card IDs explicitly listed in a local JSON allowlist are
read from SQLite, and only task-card IDs and titles are returned. No transcripts,
paths, attachments, descriptions, session actions, or database writes.

Run `npm ci --ignore-scripts` then `node --test bridge.test.mjs` in this folder.
Start with `node start.mjs <owner-readable config file>`. The config contains
`port`, `origin`, `tokenFile`, `dbPath`, and `allowlistFile`.
Keep the files outside Git; tokenFile is a JSON array of unique 32-byte hex
tokens, and allowlistFile initially contains `[]`. Do not publish credentials
in commands, issue text, or repository settings that are visible to collaborators.

For local Codex / Antigravity, register a stdio MCP command that runs
`node stdio-client.mjs codex|antigravity <tokenFile>` on the Mac. The stdio
adapter forwards only the documented read-only tool. It currently expects port
4518. The browser extension and normal Codex sidebar still use the existing
full-featured local server.

For dedicated cloud projects, send `CF-Access-Client-Id`,
`CF-Access-Client-Secret`, and the bridge `Authorization: Bearer ...` header
through each platform's project-scoped secret settings; store them in neither
the prompt nor repo. Allow only the dedicated hostname. Verify that an
unauthenticated request is denied at Cloudflare, a request missing the
bridge bearer token is denied by the origin, and a fully authenticated request
returns the expected explicitly shared task cards. A Mac that is offline or
asleep cannot serve remote reads.
