<p align="center">
  <img src="./icon-192.png" width="72" height="72" alt="" />
</p>

<h1 align="center">Typst Editor</h1>

<p align="center">
  <strong>A self-hosted, collaborative editor for Typst.</strong><br />
  Write together in real time. See the PDF as you type. Review changes before they land.
</p>

<p align="center">
  <a href="#installation"><strong>Quick start</strong></a> ·
  <a href="docs/usage/using-the-editor.md">Editor guide</a> ·
  <a href="docs/self-hosting/installation.md">Self-hosting</a> ·
  <a href="docs/usage/agents-and-mcp.md">MCP</a> ·
  <a href="docs/README.md">All docs</a>
</p>

<p align="center">
  <a href="https://github.com/fl-grtg/typst-editor/actions/workflows/ci.yml"><img src="https://github.com/fl-grtg/typst-editor/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/fl-grtg/typst-editor/releases/latest"><img src="https://img.shields.io/github/v/release/fl-grtg/typst-editor" alt="Latest release" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/fl-grtg/typst-editor" alt="License" /></a>
</p>

<a href="./.github/screenshot.png">
  <img src="./.github/screenshot.png" width="100%" alt="The Alpine field report open alongside its style and methods files. The live PDF shows a mountain illustration and a chart of first flowering dates." />
</a>

Typst Editor runs in your browser. Your server stores projects and synchronizes edits. Each browser compiles its own live preview with [Typst](https://typst.app/) and WebAssembly. The Docker image includes everything you need to get started, including SQLite and the Typst CLI for server-side exports.

## From field notes to a finished report

The report above shares a project with a style module, a chapter, an illustration and survey data. Add a slide deck to the same project and it can use all four. Each document compiles independently, so you can change the slides without changing the report.

- **Write.** Start from a template or import a ZIP. See a function's parameters as you type and get suggestions for arguments, file paths and citations. Jump between a passage in the PDF and its source.
- **Navigate.** Find files and commands with fuzzy search. Jump to a definition, find its references or rename a label across the project.
- **Cite.** Keep references in a `.bib` file or sync a collection from Zotero.
- **Review.** Select text in the PDF preview to copy it. With click sync on, the editor selects the matching source too. Comment directly in the preview, including in the preview-only view, or click a highlighted passage to reopen the discussion. Ambiguous or outdated passages can still be copied but cannot start a discussion. Follow comments across files in the sidebar and accept individual changes or the whole proposal.
- **Compare.** Select any two saved versions to compare the source or rendered pages. Restore a previous version or record versions as Git commits.
- **Publish.** Export a document as PDF, SVG, PNG or `.typ`. Right-click a raster graphic in the preview or press and hold it on a touchscreen to download the verified original or a PNG of the rendered area. With the preview focused, Shift+F10 lists downloads on visible pages. Download the whole project as a ZIP.

## Installation

With Docker and the Compose plugin installed, run these commands in an empty directory:

```bash
curl -fsSLO https://raw.githubusercontent.com/fl-grtg/typst-editor/main/compose.yml
docker compose up -d
docker compose logs app | grep "invite code"
```

Open [127.0.0.1:8978](http://127.0.0.1:8978) and sign up with the invite code from the logs. Choose **New project** and pick a template to see your first PDF.

New installations use `stable` by default. See [Docker channels](docs/self-hosting/installation.md#docker-channels) to pin a release or opt into `nightly`. Already running the editor? [Review the upgrade steps](docs/self-hosting/backup-and-upgrades.md#upgrading) before replacing your Compose file.

The default setup listens on localhost and keeps the database and uploaded files in a Docker volume. The generated invite code works only during the first run. To keep registration available after a restart, set `REGISTRATION_INVITE_TOKEN` in `.env` before starting the container.

<details>
<summary>Use Docker without Compose</summary>

```bash
docker run -d --name typst-editor \
  --restart unless-stopped \
  -p 127.0.0.1:8978:8978 \
  -v typst-data:/app/data \
  ghcr.io/fl-grtg/typst-editor:stable
docker logs typst-editor 2>&1 | grep "invite code"
```

</details>

## Hosting for a team

- [Installation](docs/self-hosting/installation.md) covers the hardened container and running without Docker.
- [Reverse proxy and TLS](docs/self-hosting/reverse-proxy.md) shows how to serve the editor over HTTPS with WebSocket support.
- [Configuration](docs/self-hosting/configuration.md) covers registration, quotas and rate limits. You can also connect an [OpenID Connect provider](docs/self-hosting/single-sign-on.md).
- [Backups and upgrades](docs/self-hosting/backup-and-upgrades.md) explains how to protect your projects before updating.

The editor serves the compiler from your own server. Documents that import `@preview` packages also need browser access to `packages.typst.org`.

## Working with agents

The built-in [MCP server](docs/usage/agents-and-mcp.md) lets clients such as Claude Code and OpenCode read projects, edit files, render pages and leave comments.

For example, give an agent a reviewer key scoped to the field notes project and ask:

> Check the first flowering dates against the survey data. Propose corrections, render the revised report and flag any remaining inconsistencies in a comment.

The agent can render its proposal without changing the original. You choose which changes to accept. You can also mention your agents in comments and use webhooks to notify them.

## Contributing

See the [development guide](docs/development/development.md) for local setup and tests. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request and use [SECURITY.md](SECURITY.md) to report vulnerabilities privately.

## License

[Apache 2.0](LICENSE). See [NOTICE](NOTICE) for third-party components.