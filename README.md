<p align="center">
  <img src="./icon-192.png" width="72" height="72" alt="" />
</p>

<h1 align="center">Typst Editor</h1>

<p align="center">
  <strong>A self-hosted workspace for writing and reviewing Typst documents.</strong><br />
  Edit together in real time. See the PDF as you type. Review changes before they land.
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
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/fl-grtg/typst-editor" alt="License" /></a>
</p>

<a href="./.github/screenshot.png">
  <img src="./.github/screenshot.png" width="100%" alt="An Alpine field report in Typst Editor. The project tree and outline sit beside the source and its live PDF, including a mountain illustration and survey results." />
</a>

Typst Editor runs in your browser. Your server stores projects and synchronizes edits. Each browser compiles its own live preview with [Typst](https://typst.app/) and WebAssembly. The Docker image includes everything you need to get started, including SQLite and the Typst CLI for server-side exports.

## From field notes to a finished report

The report above shares a project with a style module, a chapter, an illustration and survey data. Add a slide deck to the same project and it can use all four. Each document compiles independently, so you can change the slides without changing the report.

- **Write.** Start from a template or import a ZIP. Complete Typst commands, file paths and citation keys as you type. Jump between a passage in the PDF and its source.
- **Organize.** Search across files, follow a symbol to its definition and rename it across the project. Keep references in a `.bib` file or sync a collection from Zotero.
- **Review.** Invite co-authors as editors and readers as reviewers. Reviewers can comment on a line, mention a teammate or propose edits without changing the original. Accept individual changes or the whole proposal.
- **Compare.** Save a version of the entire project. Compare the source or the rendered pages, restore a previous version or record versions as Git commits.
- **Publish.** Export a document as PDF, SVG, PNG or `.typ`. Download the whole project as a ZIP.

**Optional browser notifications.** Turn on Settings > Notifications > Browser notifications for each browser session. The project bell controls which events reach the inbox. Push works over HTTPS (or localhost); on iOS/iPadOS open the editor from the Home Screen. The server generates its VAPID key in SQLite and needs outbound HTTPS to the browser push service (Google, Microsoft, Mozilla or Apple). No document or comment content is sent. Signing out or revoking the session stops delivery.

## Installation

With Docker and the Compose plugin installed, run these commands in an empty directory:

```bash
curl -fsSLO https://raw.githubusercontent.com/fl-grtg/typst-editor/main/compose.yml
docker compose up -d
docker compose logs app | grep "invite code"
```

Open [127.0.0.1:8978](http://127.0.0.1:8978) and sign up with the invite code from the logs. Choose **New project** and pick a template to see your first PDF.

Compose currently follows the rolling `main` image. See [Docker channels](docs/self-hosting/installation.md#docker-channels) to choose a release or opt into `nightly`. Already running the editor? [Review the upgrade steps](docs/self-hosting/backup-and-upgrades.md#upgrading) before replacing your Compose file.

The default setup listens on localhost and keeps the database and uploaded files in a Docker volume. The generated invite code works only during the first run. To keep registration available after a restart, set `REGISTRATION_INVITE_TOKEN` in `.env` before starting the container.

<details>
<summary>Use Docker without Compose</summary>

```bash
docker run -d --name typst-editor \
  --restart unless-stopped \
  -p 127.0.0.1:8978:8978 \
  -v typst-data:/app/data \
  ghcr.io/fl-grtg/typst-editor:main
docker logs typst-editor 2>&1 | grep "invite code"
```

</details>

## Hosting for a team

- [Installation](docs/self-hosting/installation.md) covers the hardened container and running without Docker.
- [Reverse proxy and TLS](docs/self-hosting/reverse-proxy.md) shows how to serve the editor over HTTPS with WebSocket support.
- [Configuration](docs/self-hosting/configuration.md) covers registration, quotas and rate limits. You can also connect an [OpenID Connect provider](docs/self-hosting/single-sign-on.md).
- [Backups and upgrades](docs/self-hosting/backup-and-upgrades.md) explains how to protect your projects before updating the rolling `main` image.

The editor serves the compiler from your own server. Documents that import `@preview` packages also need browser access to `packages.typst.org`.

## Working with agents

The built-in [MCP server](docs/usage/agents-and-mcp.md) lets clients such as Claude Code and OpenCode read projects, edit files, render pages and leave comments.

For example, give an agent a reviewer key scoped to the field notes project and ask it to check the report against the survey data. It can propose corrections across several files. You choose which changes to accept in the editor.

## Contributing

See the [development guide](docs/development/development.md) for local setup and tests. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request and use [SECURITY.md](SECURITY.md) to report vulnerabilities privately.

## License

[Apache 2.0](LICENSE). See [NOTICE](NOTICE) for third-party components.