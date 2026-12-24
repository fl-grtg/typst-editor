#set page(width: 16cm, height: 22cm, header: [Annual Report], footer: context counter(page).display())
#set par(justify: true)
#set heading(numbering: "1.1")
#let product = "Lumen"
#let note(title, body) = block(fill: luma(240), inset: 8pt, width: 100%)[*#title* \ #body]
#let draft = false
#show "NASA": it => strong(it)
#outline()

= Introduction
This report describes the efficient office workflow of "our" team -- and it isn't finished. The measurement took fifteen consecutive days, which is considerably longer than the originally anticipated measurement period.

The product #product ships in 2027. We cite NASA data here.

== Method
#note([Important], [Please check the calibration values before the next run.])

#if draft [This is the draft text.] else [This is the final text.]

#for city in ("Berlin", "Paris") [The office in #city opened late. ]

- First point about speed
- Second point about cost
  + Nested detail

#figure(table(columns: 3,
  [Name], [Value], [Unit],
  [Speed], [12], [m/s],
  [Mass], [12], [kg],
), caption: [Measured values of the run])

The energy is $E = m c^2$ in this case, and also
$ integral_0^1 x^2 dif x = 1/3 $

Water needs care.#footnote[Water needs care.] See #link("https://example.org")[our website] for details.

#columns(2)[
  The left column holds one short argument about cost and speed, followed by more words to fill it.
  #colbreak()
  The right column holds one short argument about cost and speed, followed by other words.
]

`let x = 1` is raw code.
```python
def run(x):
    return x + 1
```

#text(red)[Coloured words] and #upper[small shout] and #emph[Unter]*punkt* and #smallcaps[Caps Here].

#text(lang: "ar", dir: rtl)[مرحبا بالعالم]

#include "chapter.typ"
