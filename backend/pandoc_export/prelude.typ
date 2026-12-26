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

// The number of an item as Typst prints it: "1.a)" is "1)" in the outer list and "a)" in the next one.
#let list-number(it, around, n) = {
  if it.full { return numbering(it.numbering, ..around, n) }
  if type(it.numbering) != str { return numbering(it.numbering, n) }
  let signs = it.numbering.matches(regex("[1aAiIαΑ*א一壹あいアイㄱ가١۱१১ক①⓵]"))
  if signs.len() < 2 { return numbering(it.numbering, n) }
  let sign = signs.at(calc.min(around.len(), signs.len() - 1))
  numbering(it.numbering.slice(0, signs.first().start) + sign.text + it.numbering.slice(signs.last().end), n)
}
// "a)" and the like if Word and LaTeX can count these numbers themselves
#let list-style(numbers, labels) = {
  if labels.len() == 0 or labels.any(x => type(x) != str) { return "" }
  for sign in "1aAiI" { for (before, after) in (("", "."), ("", ")"), ("(", ")")) {
    if labels.enumerate().all(((i, x)) => x == before + numbering(sign, numbers.first() + i) + after) { return before + sign + after }
  }}
  ""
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
  // Typst writes no MathML for these three. main.lua makes commands from the sign under the formula.
  let signed(sign) = on-html(it => math.attach(math.limits(it.body), b: sign))
  show math.overline: signed("\u{e001}")
  show math.underline: signed("\u{e002}")
  show math.cancel: signed("\u{e003}")
  // A space in a formula stays one. The setting only tells h where it is: costs mean nothing in HTML.
  show math.equation: set text(costs: (widow: 99%))
  show h: on-html(it => if text.costs.widow == 99% { it } else { [ ] })
  show ref.where(form: "page"): on-html(it => html.elem("span", attrs: (class: mark + "page"), ref(it.target, supplement: it.supplement)))
  // Typst's HTML has no contents with a note inside a note or a citation that is a note: both stay at the heading.
  let noting() = query(bibliography).any(it => type(it.style) != str or it.style.contains(regex("note|modern-humanities|\\.csl$")))
  let bare(it, funcs) = if it.func() in funcs { if it.func() == ref and query(it.target) != () { it } } else if it.has("children") {
    it.children.map(x => bare(x, funcs)).join()
  } else if uses(it, funcs) { text-of(it, except: funcs) } else { it }
  show outline.entry: on-html(it => {
    let funcs = (footnote, ..if noting() { (cite, ref) })
    if uses(it.inner(), funcs) { link(it.element.location(), { it.prefix(); [ ]; bare(it.inner(), funcs) }) } else { it }
  })
  let around = state(mark + "around", ()) // the numbers of the lists around this one
  show enum: on-html(it => {
    let n = if it.start != auto { it.start } else if it.reversed { it.children.len() } else { 1 }
    let numbers = ()
    for c in it.children {
      let own = c.at("number", default: auto)
      if type(own) == int { n = own }
      numbers.push(n)
      n += if it.reversed { -1 } else { 1 }
    }
    let labels = numbers.map(n => list-number(it, around.get(), n))
    let style = list-style(numbers, labels)
    let inside(n, body) = { around.update(x => x + (n,)); body; around.update(x => x.slice(0, -1)) }
    elem("enum", data-style: style, data-start: str(numbers.at(0, default: 1)), {
      if it.full { html.elem("ol", for (c, n) in it.children.zip(numbers) { html.elem("li", inside(n, c.body)) }) } else { inside(0, it) }
      if style == "" { elem("numbers", for x in labels { html.elem("p", x) }) }
    })
  })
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
  show figure: on-html(it => { note(it); if it.kind in (table, raw) or uses(it.body, (table, raw)) or not uses(it.body, (..layouts, ..shapes.filter(x => x != place))) { it } else {
    html.elem("figure", { picture(if it.body.func() == place { it.body.body } else { it.body }); it.caption }) // place has no size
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

  elem("index", [])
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
    for (it, number) in all(heading, heading) { entry(it, "heading", number, data-level: str(it.level), data-outlined: repr(it.outlined), data-text: text-of(it.body, except: (footnote,))) }
    for (it, number) in all(math.equation.where(block: true), math.equation) { entry(it, "equation", number) }
    for (it, number) in all(figure, figure) {
      entry(it, if it.kind == table { "table" } else if it.kind == image { "figure" } else { "other" }, if it.caption == none { [] } else { number },
        data-text: if it.caption == none { "" } else { text-of(it.caption.supplement) })
    }
    for it in query(bibliography) { entry(it, "bibliography", [], data-level: if it.full { "1" } else { "0" }, data-style: if type(it.style) == str { it.style } else { "own" }, data-text: it.sources.map(x => if type(x) == str { x } else { "" }).join("\n")) }
  }
  elem("end", [])
}
