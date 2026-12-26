# web/ – frontend sources

`index.html` (repo root) is **generated** from the files in this directory and not committed. Edit the sources, then rebuild:

```bash
python web/build.py          # writes ../index.html (make dev, make test and the Docker build run it too)
```

The build is a plain concatenation (Python standard library only, no Node). Each line of the form
`@@include css/00-tokens.css@@` in `index.shell.html` is replaced verbatim by that file's content.
The served frontend is still one file.

The one thing the build rewrites is lengths: `px` in the CSS and the `width`/`height` of icons become `rem`, so that
the interface size (Settings > Appearance) only has to set the root font size.

- In CSS, write `px` as usual. Write `PX` for a length that must not scale: document text and its gutter, printed pages, units inside an SVG.
- In JS, a size of the interface is `uiPx(n)` or a `rem` string. Measured positions need no conversion.
- Layout breakpoints in JS use `uiMatch(query)` instead of `matchMedia(query)`. Media queries in the CSS follow by themselves.

## Layout

| Path | Content |
|---|---|
| `index.shell.html` | Head, markup (`<body>`), script tags and the include markers |
| `css/NN-*.css` | Stylesheet sections in cascade order (tokens, base, shell, editor, preview, menus, popovers, modal, responsive) |
| `js/00-imports.js` … `js/98-format-toolbar.js` | The main `<script type="module">`, split at its existing section boundaries; files are concatenated in filename order into **one module scope** |
| `js/ui-layer.js` | The second, classic `<script>` (menubar, export menu, rail) |

## Rules

- The `js/NN-*.js` files share one scope: they are *not* standalone modules. Order matters (filename prefix).
- Do not add banner comments that duplicate section names; keep the section comment at the top of each file.
- Next step (planned): turn these into real ES modules with explicit imports.
