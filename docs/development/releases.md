# Releasing Typst Editor

Develop on `main`. Its rolling Docker tags are `main`, `nightly` and `sha-<short commit>`. Only a final `vMAJOR.MINOR.PATCH` tag publishes stable images. Release versions in increasing order; there is no parallel maintenance line.

1. Set `project.version` in `pyproject.toml` without the `v`. Review the changes since the previous tag, update the release notes and check the Python image digest and pinned dependencies.
2. Merge the reviewed PR. Wait for green `main` CI, including both native Compose smoke tests and the browser suite. Test an upgrade and backup restore on a copy, not live data.
3. Check that the exact version is unused in both Git and GHCR. After approval, tag the tested commit, for example `git tag -a v0.3.0 <tested-sha> -m "Typst Editor v0.3.0"` and `git push origin refs/tags/v0.3.0`. Never move or reuse a release tag.
4. Wait for tag CI. Use `docker buildx imagetools inspect ghcr.io/fl-grtg/typst-editor:0.3.0` and repeat for `0.3`, `stable` and `latest`. Verify the same digest and both Linux architectures. Pull `stable` and test a fresh install.
5. Create a GitHub Release from the existing tag. Select the previous tag, generate notes (categories in `.github/release.yml`), put the highlights and upgrade instructions first, then review and publish.
6. First stable release only: switch the Compose fallback and quick-start examples from `main` to `stable` in a follow-up PR. Keep `main` as a rolling alias for existing installations.

If alias publication fails, rerun only the failed publish job within seven days so it uses the original tested archives. It checks the existing version against both manifests before repairing aliases. A mismatch stops publication; do not overwrite the version.
