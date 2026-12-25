// Wraps a document for the HTML step of the Word and LaTeX export (backend/convert_export.py). Typst's own HTML export
// already writes headings, lists, tables, captions, notes, citations and MathML. The rules here keep what it would
// leave out: layout containers become their content, drawings become pictures, equations and tables get marks for
// main.lua. An index at the end names every heading, equation and figure with the number that Typst gave it.
#let paper = 16cm // width for what is measured relative to the page

#let text-of(it, except: ()) = {
  if type(it) == str { return it }
  if type(it) != content or it.func() in except { return "" }
  if it == [ ] or it.func() in (parbreak, linebreak) { return " " }
  for name in ("text", "body", "child") { if it.has(name) { return text-of(it.at(name), except: except) } }
  if it.has("children") { it.children.map(x => text-of(x, except: except)).join("", default: "") } else { "" }
}

#let opaque = (context none).func() // nobody can look inside a context
#let shapes = (line, curve, polygon, rect, square, circle, ellipse, place)
#let layouts = (grid, stack, opaque)

// Whether one of the element functions is used, at most 8 levels deep: this runs for every block.
#let uses(it, funcs, depth: 8) = {
  if type(it) == array { return it.any(x => uses(x, funcs, depth: depth)) }
  if type(it) != content { return false }
  if it.func() in funcs { return true }
  if depth == 0 { return false }
  for name in ("body", "child", "children") { if it.has(name) and uses(it.at(name), funcs, depth: depth - 1) { return true } }
  false
}

#let picture(it) = context {
  let it = pad(x: 2pt, y: 4pt, it) // letters reach over the edge of their line
  let free = measure(it)
  // Relative sizes need a page: an endless one would make them zero.
  html.frame(if free == measure(it, width: paper) and free.width > 0pt { it } else { block(width: paper, it) })
}

#let align-letter(it, x) = {
  let a = if type(it) == function { it(x, 1) } else if type(it) == array { if it.len() == 0 { auto } else { it.at(calc.rem(x, it.len())) } } else { it }
  let a = if type(a) == alignment { a.x } else { none }
  if a == right or a == end { "r" } else if a == center { "c" } else if a == left or a == start { "l" } else { "d" }
}
#let shares(columns) = { // each column as a part of the width, if all of them have a size
  if type(columns) != array or columns.len() == 0 or columns.any(x => type(x) not in (fraction, ratio)) { return "" }
  let free = 1 - columns.filter(x => type(x) == ratio).sum(default: 0%) / 100%
  let parts = columns.filter(x => type(x) == fraction).sum(default: 0fr)
  columns.map(x => if type(x) == ratio { x / 100% } else { calc.max(free, 0.1) * (x / parts) }).map(str).join(" ")
}

#let export(mark, tex, doc) = {
  let on-html(new) = it => context if target() == "html" { new(it) } else { it }
  let elem(name, ..attrs, body) = html.elem("div", attrs: (class: mark + name, ..attrs.named()), body)
  let part(it) = it.at("body", default: none)
  let cells(it) = for c in it.children {
    if c.func() in (grid.header, grid.footer) { cells(c) } else if part(c) != none { block(part(c)) }
  }

  // Templates set the language inside their own function, where Typst's HTML does not look: count it by paragraph.
  let languages = state(mark + "languages", (:))
  show par: on-html(it => { let lang = text.lang; languages.update(n => n + ((lang): n.at(lang, default: 0) + 1)); it })

  let lines(it) = { parbreak(); it.body; parbreak() }
  // A numbering can depend on where it is used, for example on the chapter: note each number at its element.
  let noted = label(mark + "number")
  let number(it) = {
    let c = if it.func() == figure { it.counter } else { counter(it.func()) }
    if it.numbering == none or c == none { [] } else { numbering(it.numbering, ..c.at(it.location())) }
  }
  let note(it) = [#metadata((it.func(), it.location(), number(it)))#noted]
  show heading: on-html(it => { note(it); it })

  show align: on-html(lines)
  // A bare box or line behind the text is decoration. As a picture it would stand between the lines.
  show place: on-html(it => if it.body.func() in (rect, square, line) and part(it.body) == none { none } else { it.body })
  show pad: on-html(lines)
  show columns: on-html(part)
  show move: on-html(part)
  show scale: on-html(part)
  show skew: on-html(part)
  show rotate: on-html(it => if uses(it, (image, ..shapes)) { picture(it) } else { it.body })
  show pdf.artifact: on-html(part)
  show hide: on-html(it => none)
  show repeat: on-html(it => none)
  show math.cancel: on-html(part)
  show h: on-html(it => [ ])
  show grid: on-html(cells)
  show stack: on-html(it => if uses(it, shapes) and text-of(it).len() < 40 { picture(it) } else { for c in it.children { if type(c) == content { block(c) } } })
  let shape = on-html(it => if part(it) == none { picture(it) } else { it.body })
  show rect: shape
  show square: shape
  show circle: shape
  show ellipse: shape
  show curve: on-html(picture)
  show polygon: on-html(picture)
  show line: on-html(it => if it.angle == 0deg and it.end == none { html.elem("hr") } else { picture(it) })
  // A canvas has a fixed size and places everything itself, also its text (cetz, fletcher, lilaq).
  let canvas = on-html(it => if it.width != auto and it.height != auto and uses(it, (place,)) and text-of(it, except: (place,)).trim() == "" { picture(it) } else { it })
  show block: canvas
  show box: canvas
  show figure: on-html(it => { note(it); if it.kind in (table, raw) or uses(it.body, (table, raw)) or not uses(it.body, (..layouts, ..shapes)) { it } else {
    html.elem("figure", { picture(it.body); it.caption })
  }})
  show table: on-html(it => {
    let n = if type(it.columns) == array { it.columns.len() } else { 0 }
    elem("table", data-align: range(n).map(x => align-letter(it.align, x)).join("", default: ""), data-widths: shares(it.columns), it)
  })
  show math.equation.where(block: true): on-html(it => { show align: on-html(part); note(it); elem("equation", it) })
  show cite: on-html(it => if tex {
    html.elem("span", attrs: (class: mark + "cite", data-key: str(it.key), data-form: if it.form == none { "none" } else { it.form }), {
      if it.supplement != none { html.elem("span", attrs: (class: mark + "supplement"), it.supplement) }
      it
    })
  } else { it })

  doc

  let entry(it, kind, number, ..attrs) = elem("entry", data-kind: kind, data-label: if it.at("label", default: none) == none { "" } else { str(it.label) }, ..attrs, link(it.location(), number))
  context {
    let all(target, func) = { // pairs of element and number; the notes have the same order, some can be missing
      let notes = query(noted).map(x => x.value).filter(x => x.first() == func)
      let n = 0
      () // also for a document without any
      for it in query(target) {
        if n < notes.len() and notes.at(n).at(1) == it.location() { ((it, notes.at(n).last()),); n += 1 } else { ((it, number(it)),) }
      }
    }
    let found = languages.final().pairs().sorted(key: x => -x.last())
    if found != () { elem("lang", data-lang: found.first().first(), []) }
    for (it, number) in all(heading, heading) { entry(it, "heading", number, data-level: str(it.level), data-text: text-of(it.body)) }
    for (it, number) in all(math.equation.where(block: true), math.equation) { entry(it, "equation", number) }
    for (it, number) in all(figure, figure) {
      entry(it, if it.kind == table { "table" } else if it.kind == image { "figure" } else { "other" }, if it.caption == none { [] } else { number },
        data-text: if it.caption == none { "" } else { text-of(it.caption.supplement) })
    }
    for it in query(bibliography) { entry(it, "bibliography", [], data-level: if it.full { "1" } else { "0" }, data-text: it.sources.map(x => if type(x) == str { x } else { "" }).join("\n")) }
  }
}
