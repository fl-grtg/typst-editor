# Agents and MCP

[Back to the documentation index](../README.md)

Typst Editor has a built-in [Model Context Protocol](https://modelcontextprotocol.io) server. AI agents such as Claude Code, OpenCode and other MCP clients can read and edit your projects, render pages, export documents, comment and hand in proposals. They work on the live text, so people typing at the same time are not disturbed.

## Endpoint

- URL: `https://typst.example.com/mcp` (your server address plus `/mcp`).
- Transport: Streamable HTTP.
- Authentication: `Authorization: Bearer tpe_...` with an API key.

## API keys

Create keys in the app under **Settings > API keys**. The full key is shown once; the server only stores its hash.

Each key has:

| Property | Values | Meaning |
|---|---|---|
| Agent name | public | Choose a recognizable name. Comments, proposals and mention suggestions show the agent and its owner. Older keys without profiles keep their previous author name. |
| Role | `reader`, `reviewer`, `editor`, `manager` | Read and render; additionally comment and propose; additionally write directly and merge; additionally manage sharing and Git on owned projects. Your actual access always limits the key. |
| Webhook | optional public HTTPS URL | Sends a best-effort POST with `{"event":"inbox","agent":"..."}` when an item arrives. Can be changed, tested or removed per key. No document or comment content is included. |
| Expiry | optional | The key stops working after this date. |
| Scope | optional, `/Project` or `/Project/Folder` | Only this project is visible. A folder restricts writes and reference rewrites, not reading or comments. Folder keys cannot merge packages or correct another author's proposal. |

Keys can be revoked at any time. The app keeps a log of the last 500 tool calls per key.

### Collaboration

Only the key owner's account (including its API keys) can mention an agent. The `@` menu lists only your own agents. If a webhook is configured, other members' replies and reviews also stay out of that agent's inbox and cannot wake the webhook.

Choose the agent from the `@` menu to insert `@[Math helper](alice)`. A unique, simple name also works as `@Proofreader`. Each key has its own inbox. Acknowledging a message does not mark the owner's notifications or another agent's messages as read. If a webhook is offline, the message stays in the inbox. Configure the receiving automation to read `inbox()` and acknowledge handled IDs with `inbox(ack=[...])`.

Use `package=<id>` with listing, reading, searching, rendering and exporting to inspect a proposal without writing live. Pass the same ID on edits. `render` also accepts a list of compatible packages. Use `snapshot=<id>` instead for a saved project. `review` records feedback as a revision-specific discussion comment, not a merge gate.

### Legacy and API modes

The settings UI uses one role selector. New editors and managers edit directly, including in shared projects. Existing keys retain their mode until changed.

| Mode | Behaviour |
|---|---|
| `auto` (default) | Edits apply directly in projects nobody else is a member of. In shared projects, changes become proposals. |
| `direct` | Edits apply directly wherever the key's role allows it. |
| `propose` | Changes to documents and files always become proposals. |

Reviewer keys always create proposals. Creating projects, folders and personal templates is never turned into a proposal.

A key cannot create or switch to a key with more rights or a freer mode than its own.

## Connecting a client

### Claude Code

```bash
claude mcp add --transport http typst-editor https://typst.example.com/mcp \
  --header "Authorization: Bearer tpe_xxxxxxxx_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
```

### OpenCode

In `opencode.json`:

```json
{
  "mcp": {
    "typst-editor": {
      "type": "remote",
      "url": "https://typst.example.com/mcp",
      "headers": {
        "Authorization": "Bearer {env:TYPST_EDITOR_KEY}"
      }
    }
  }
}
```

### Other clients

Register a Streamable HTTP MCP server with the URL above and the `Authorization` header. Keep the key out of files you commit. Check the connection by asking the agent to list `/`.

## The skill

[`skills/typst-editor/SKILL.md`](../../skills/typst-editor/SKILL.md) is a short skill that teaches an agent the workflow and rules of this server. Copy the `skills/typst-editor` folder into your client's skills directory (for Claude Code, for example `~/.claude/skills/`).

## Tools

The server describes its tools to the client. Overview:

| Tool | Purpose |
|---|---|
| `ls` | List projects, folders, documents and files. |
| `read` | Read a document or file, optionally with an outline of imports and open comments. |
| `write` | Create or overwrite a document or file. |
| `edit` | Replace exact text passages; all edits of one call apply atomically. |
| `move` | Rename or move documents, files, folders and projects, rewriting references. |
| `delete` | Move something to the trash. |
| `search` | Search across projects. |
| `render` | Compile a document and return errors, or images of selected pages. |
| `export` | Export as PDF, SVG, PNG, ZIP, Word or LaTeX; returns a download link valid for 5 minutes. For Word and LaTeX, `issues` lists what to check; the code `text` means that words are missing and comes with samples. |
| `upload` | Get a one-time curl link for large files. |
| `comment` | Add, answer, resolve or delete comments. |
| `propose` | Hand in several changes as one proposal package. |
| `inbox` | Wait for mentions and review results, and acknowledge them. |
| `capabilities` | Check effective rights before making changes. |
| `history`, `snapshot`, `diff`, `restore` | Inspect, save and compare versions; restore as a proposal by default. |
| `review`, `merge`, `suggestion` | Discuss packages, preview or accept a selection, decide standalone suggestions. |
| `fonts`, `library` | Inspect fonts and copy modules with dependencies. |
| `git`, `share` | Manage a GitHub mirror, commits, pushes, project membership and invitations. |
| `zotero` | Search connected libraries and retrieve items with an unscoped key. Link, cite and sync operations affect live bibliographies; use item data in a proposal instead for review. |

## Paths

Agents address everything by path:

- `/Project/Folder/Document` for a document (a document is its title).
- `/Project/img/logo.png` for a file.
- `/Project/.proposals/` for proposal packages, `/.templates/` for personal templates, `/.trash/` for deleted items.
- `Title@owner` for projects shared with you by another user.

## Limits

- Tool calls are rate-limited per key, see `RATE_MCP_PER_MIN` in [Configuration](../self-hosting/configuration.md).
- A document text can be up to 1 MB, a file up to 10 MB. Use `upload` for files larger than about 100 KB.
- `render` and `export` need the Typst CLI on the server. The Docker image includes it.

Tool errors are returned as JSON with `code`, `message` and usually a `hint`, for example `stale_version`, `compile_error` or `rate_limited`. The skill lists how an agent should react to each.
