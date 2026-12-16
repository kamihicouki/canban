# Local Canban agent bridge
This opt-in sidecar is distinct from the desktop `server/index.mjs` stdio MCP App.
It binds only to loopback and can be placed behind a named Cloudflare Tunnel and
an Access service-auth policy. Do not tunnel the desktop MCP server or database.
The HTTP server exposes only `POST /mcp` and `GET /v1/cards`, with bearer
authentication. Only card IDs explicitly listed in a local JSON allowlist are
read from the board's read-only SQLite connection. Card responses contain the
task-card ID and title.

Run `npm ci --ignore-scripts` then `npm test` in this folder.
Start with `node start.mjs <owner-readable config file>`. The config contains
`port`, `origin`, `tokenFile`, `dbPath`, and `allowlistFile`.
Keep these files outside Git and restrict token files to the owner (mode 0600).
`allowlistFile` initially contains `[]`. The original `tokenFile` format is
a JSON array of unique 32-byte lowercase hex tokens. It enables the existing
read-only card tool and endpoint.

## Agent inbox

To enable messaging, configure the sidecar's `tokenFile` as a JSON object
mapping up to eight stable agent IDs to distinct 32-byte lowercase hex tokens.
An ID starts with a lowercase letter and uses at most 32 characters from
`a-z`, `0-9`, `_`, and `-`. Give each agent only its own token. IDs own
their inbox history. Keep the ID when rotating a token for the same agent and
assign a new ID to a different agent.

| MCP tool | Arguments | Result |
| --- | --- | --- |
| `canban_send_message` | `to`, `body`, `requestId` | A receipt with `id` and `createdAt` |
| `canban_list_inbox` | Optional `beforeMessageId` | Up to 20 received messages, newest first. Pass the returned `nextBeforeMessageId` to read the next page |
| `canban_reply_to_message` | `messageId`, `body`, `requestId` | A receipt for a reply delivered to the original sender |

The bearer token determines the sender and the visible inbox. Named agents can
address any configured agent ID. A reply requires a message received by the
authenticated agent. A message body contains up to 2,000 Unicode characters
and is untrusted text to be read on demand. A `requestId` uses 1–64 characters
from `A-Z`, `a-z`, `0-9`, `_`, and `-`. Reuse it with the same arguments
to get the same receipt, including after restarting the bridge. Each sender's
request IDs are shared between sends and replies.

The Mac stores explicitly sent text and delivery metadata in
`agent-bridge/inbox.sqlite` under the usual [Canban data directory](../../docs/local-layout.md#保存先).
For fixture testing, set `CANBAN_DATA_DIR` to an isolated directory and point
`dbPath` at a synthetic board. Inbox reads happen through explicit MCP calls.

## Local stdio clients

Run `node stdio-client.mjs <agentId> <tokenFile> [port]` on the Mac. Use a
single-entry named token file for that agent. The legacy form with an array and
`codex` or `antigravity` remains supported. The port defaults to 4518. The
browser extension and normal Codex sidebar use the separate desktop server.

## Cloud clients

For dedicated cloud projects, send `CF-Access-Client-Id`,
`CF-Access-Client-Secret`, and the bridge `Authorization: Bearer ...` header
through each platform's project-scoped secret settings; store them in neither
the prompt nor repo. Allow only the dedicated hostname. Verify that an
unauthenticated request is denied at Cloudflare, a request missing the
bridge bearer token is denied by the origin, and a fully authenticated request
returns the expected explicitly shared task cards. A Mac that is offline or
asleep cannot serve remote reads.
