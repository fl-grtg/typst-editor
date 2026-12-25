# Patched Typst compiler

The preview runs `typst-ts-web-compiler` 0.8.0-rc3 with one addition: after a compile it can also say, for every
printed letter, where it sits on the page, which characters of which source file produced it, and which paragraph,
cell or heading it belongs to. Typst knows all of this while laying out a page, but the PDF no longer contains it.
Selecting, copying and commenting on text in the preview are built on it (`web/js/features/paper*.js`).

- `glyph_map.rs`: the addition. It reads the finished pages and changes nothing about compiling or the PDF.
- `typst.ts.patch`: registers it as output format `3` (`map`) next to the PDF.
- `build.sh <work folder>`: clones, patches, builds and installs into `vendor/`.
- `install.py`: gives the result the names the published JavaScript bundle expects.

## Format

Little endian. Four `u32` sizes: run fields, glyph fields, text bytes, file name bytes. Then:

| Part | Per item |
| --- | --- |
| Runs, 18 fields | page, first glyph, glyph count, text start, text length, block id, block kind, enclosing kinds (bit set), cell id, transform (6 × `f32`), size, ascender, descender (`f32`) |
| Glyphs, 6 fields | x, width (`f32`), start and end in the run's text (2 × 16 bit), file number × 2 + exact, source start, source end |
| Text | UTF-8, the runs one after another |
| Files | one Typst file id per line |

"Exact" means the source range is this very letter. Otherwise it is the piece of code that printed it, such as `#name`.
Letters without any source (list markers, numbers) have file number `0xffffffff`.

## Updating Typst

Raise the versions in `build.sh` and in `scripts/vendor.py` together, run `build.sh`, then `pytest e2e/test_paper.py`. `install.py` stops with an error if the bundle's glue no longer fits.
