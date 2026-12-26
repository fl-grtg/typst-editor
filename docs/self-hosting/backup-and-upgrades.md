# Backups and upgrades

[Back to the documentation index](../README.md)

## What to back up

Everything lives in `DATA_DIR` (`/app/data` in the container):

| Path | Content |
|---|---|
| `app.db` | SQLite database: accounts, projects, documents, comments, versions, API keys. |
| `files/` | Uploaded project files (images, bibliographies, fonts, modules) and the PDFs of sources. |
| `git/` | Git repositories of projects that save their versions with Git. |
| `.secret_key` | Key that encrypts the Git access tokens in `app.db`. Kept out of the backup archive on purpose; without it, project owners enter their tokens again. |
| `.invite_token` | Generated invite code, if you did not set `REGISTRATION_INVITE_TOKEN`. |
| `backup/` | Backups written by the backup script. |
| `package-cache/` | Downloaded `@preview` packages. Not part of a backup: the server downloads them again. |

Your `.env` or `config.toml` holds the rest of the state worth keeping.

## Creating a backup

[`scripts/backup.py`](../../scripts/backup.py) is part of the image. It writes a consistent copy of the database (`VACUUM INTO`, safe while the app is running), checks it with `PRAGMA integrity_check` and archives `files/` and `git/` next to it:

```bash
docker compose exec app python scripts/backup.py
```

Output in `DATA_DIR/backup/`:

- `app-YYYYMMDD-HHMMSS.db`
- `app-YYYYMMDD-HHMMSS-files.tar.gz`

Options:

| Option | Description |
|---|---|
| `--keep N` | Keep the newest `N` backups, delete older ones (default `7`, minimum `1`). |
| `--no-include-files` | Back up only the database. |
| `--dry-run` | Print the target paths without writing anything. |

Backups are `chmod 600` but not encrypted. They contain password hashes and sessions. Copy them off the host and encrypt them, for example:

```bash
docker compose cp app:/app/data/backup ./typst-backup
age --encrypt -r <recipient> -o app.db.age typst-backup/app-20260101-030000.db
```

### Scheduling

Run the script from the host's cron or a systemd timer, for example nightly at 03:00:

```cron
0 3 * * * cd /srv/typst-editor && docker compose exec -T app python scripts/backup.py --keep 14
```

## Restoring a backup

There is no restore command; the backup script never replaces live data. To restore manually:

1. Stop the app: `docker compose stop app`. Keep the original data untouched. Configure the `app` mount at `/app/data` to use a **new, empty** volume or writable directory owned by UID 999.
2. Put a matching backup pair in `./typst-backup` and adjust the timestamps below. Use the Compose service so the restore goes to the configured mount, not an unrelated volume named `typst-data`:

   ```bash
   docker compose run --rm --no-deps -v "$PWD/typst-backup:/backup:ro" --entrypoint sh app -ec '
     cd /app/data
     test -z "$(ls -A)"
     cp /backup/app-20260101-030000.db app.db
     tar -xzf /backup/app-20260101-030000-files.tar.gz'
   ```

   UID 999 must be able to read the backup pair. Restore `.secret_key` separately if applicable.
3. Run `docker compose up -d` to recreate the app with the new mount. Check documents, attachments and PDF export before resuming writes.

Test a restore on a separate volume from time to time, so you know the backups work.

## Upgrading

**Already using `:main`?** Your existing Compose file keeps following development builds. The new file defaults to `stable`. To stay on the rolling channel, set `TYPST_EDITOR_TAG=nightly` in `.env` before adopting the new file. Do not switch to a stable release older than your running build.

Before changing [channels](installation.md#docker-channels), keep your current Compose files, settings and exact image reference. Pause writes, back up the data and copy the backup off the host:

```bash
docker compose exec app python scripts/backup.py   # back up first
docker compose cp app:/app/data/backup ./typst-backup
```

**From v0.1.0:** the original `app` was built locally and mounted `${COMPOSE_DATA_PATH:-./data}:/app/data`. Keep that bind mount **instead of** `typst-data:/app/data` when adopting the published image. Check the resolved host path with `docker compose config` locally before starting. An empty volume looks like a fresh installation. If you see a new invite code instead of your accounts, stop and check the mount.

**Behind a reverse proxy?** Review the [proxy setup](reverse-proxy.md). With `TRUST_PROXY=true`, include the actual proxy peer in `FORWARDED_ALLOW_IPS`. The default only trusts loopback, not a Docker bridge. Verify HTTPS sign-in and client IP handling before reopening traffic.

**Upgrading from a one-service Compose file?** Pulling the image alone keeps local compilation. To enable compiler isolation, download the current file alongside yours and compare them once:

```bash
curl -fsSL https://raw.githubusercontent.com/fl-grtg/typst-editor/main/compose.yml -o compose.new.yml
diff -u compose.yml compose.new.yml
```

Merge the new service, app settings, mounts, volumes and network into `compose.yml`, keeping your project name, data mount, ports and other overrides. Leave fonts on `app`; no data or font migration is needed. Keep using the same `-f` flags if you use an overlay. Then run the usual update:

```bash
docker compose pull
docker compose up -d
```

Check `docker compose ps` for a healthy `compiler`, then verify the app can reach it with `docker compose exec app python -c 'from backend import render; assert render.TYPST_SOCKET and render._typst_tag() != "unknown"'`.

With plain Docker, pull your chosen tag, then re-create the container with the same volume.

Database migrations run automatically on startup and are append-only. If the app cannot initialize `DATA_DIR` after an upgrade, it logs the reason and exits; check volume permissions and free disk space, and restore the backup you made before the upgrade if needed.

### Rollback

Do not point older code at an upgraded database. Stop both services, retain the upgraded data and restore the previous Compose configuration and exact image (or original local build). [Restore the pre-upgrade backup](#restoring-a-backup) to a separate empty mount using that version. Changes since the backup will not be in the restored copy.

## Rotating the invite code

- If you set `REGISTRATION_INVITE_TOKEN`: change the value in `.env` and run `docker compose up -d`.
- If the code was generated: the entrypoint only generates and applies it on the start that creates the database, so after a restart it is no longer active. Set `REGISTRATION_INVITE_TOKEN` explicitly to enable sign-up with a code again.

Existing accounts and project invite links are not affected.

## Logs

```bash
docker compose logs -f app
```

Compose keeps three rotated log files of 10 MB each.
