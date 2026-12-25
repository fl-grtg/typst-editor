"""Random nested documents through the real import: they compile, and every word is in the PDF.

The generator builds Pandoc's own document tree and lets Pandoc write it as Markdown or Word. The seeds are fixed, so a
failure can be repeated. It aims at the places where Typst gives text a meaning: the edges of brackets and lines."""
import itertools
import json
import random
import re
import shutil
import subprocess

import pytest
from docx_samples import png

pytest.importorskip("pypdf")
from test_convert import pdf_words, run  # skips without Pandoc 3.15

from backend import convert

IDS = ["a", "h", "t", "eq:q"]
EDGE = ["/", "=", "+", "-", "1.", "==", "/x", "//", "/*", "*/", "#x", "@no", "$", "<x>", "\\", "~", "_", "`", ";", "(p)", ".foo", ":", '"', "'", "*", "{", "--", "http://e.org"]


def node(kind, content=None):
    return {"t": kind} if content is None else {"t": kind, "c": content}


def attr(name="", *classes):
    return [name, list(classes), []]


class Document:
    def __init__(self, seed, word_file):
        self.random, self.word_file, self.words, self.inside = random.Random(seed), word_file, [], set()
        self.numbers = itertools.product("bcdfghjkmnpqrtvw", repeat=3)

    def word(self):
        self.words.append("zs" + "".join(next(self.numbers)) + "z")
        return node("Str", self.words[-1])

    def within(self, what, make, *args):
        before, self.inside = self.inside, self.inside | what
        try:
            return make(*args)
        finally:
            self.inside = before

    def text(self, depth):
        r, out = self.random, []
        if r.random() < 0.4:
            out += [node("Str", r.choice(EDGE))] + [node("Space")] * (r.random() < 0.8)
        for _ in range(r.choice([1, 1, 2, 3])):
            out += self.inline(depth) + [node("Space")] * (r.random() < 0.6)
        if r.random() < 0.2:
            out.append(node("Str", r.choice(EDGE)))
        if r.random() < 0.25 and "heading" not in self.inside:
            out += [node("LineBreak")] * r.choice([1, 2])
        return out

    def inline(self, depth):
        r = self.random
        kinds = ["Str"] if depth <= 0 else ["Str", "Str", "Strong", "Emph", "Strikeout", "SmallCaps", "Span", "Code", "Math", "Image", "Link", "Note", "Cite"]
        kind = r.choice([k for k in kinds if k not in self.inside])
        if kind == "Str" or kind == "Cite" and self.word_file:
            return [self.word()]
        if kind == "Span":
            return [node(kind, [attr(r.choice(IDS), r.choice(["mark", "x"])), self.text(depth - 1)])]
        if kind == "Code":
            return [node(kind, [attr(), self.word()["c"] + r.choice(["", "/", "`"])])]
        if kind == "Math":
            return [node(kind, [node("InlineMath"), "x^2"])]
        if kind == "Image":
            return [node(kind, [attr(), [], [r.choice(["ok.png", "gone.png", "https://e.org/a.png"]), ""]])]
        if kind == "Link":
            return [node(kind, [attr(), self.within({"Link"}, self.text, depth - 1), [r.choice(["#a", "#h", "#t", "#gone", "https://e.org/a_b"]), ""]])]
        if kind == "Note":
            return [node(kind, self.within({"Note"}, self.blocks, depth - 1, 1))]
        if kind == "Cite":
            name = r.choice(IDS)
            one = {"citationId": name, "citationPrefix": [], "citationSuffix": [], "citationMode": node("NormalCitation"), "citationNoteNum": 0, "citationHash": 0}
            return [node(kind, [[one], [node("Str", f"[@{name}]")]])]
        return [node(kind, self.text(depth - 1))]

    def blocks(self, depth, count=0):
        return [self.block(depth) for _ in range(count or self.random.choice([1, 1, 2]))]

    def block(self, depth):
        r = self.random
        kind = "Para" if depth <= 0 else r.choice(["Para", "Para", "Header", "BulletList", "OrderedList", "DefinitionList", "BlockQuote", "CodeBlock", "Table", "Table", "Figure"])
        if kind == "Header":
            return node(kind, [r.choice([1, 2]), attr(r.choice(IDS)), self.within({"heading"}, self.text, depth - 1)])
        if kind == "BulletList":
            return node(kind, [self.item(depth) for _ in range(2)])
        if kind == "OrderedList":
            return node(kind, [[r.choice([1, 3]), node("Decimal"), node("Period")], [self.item(depth)]])
        if kind == "DefinitionList":
            return node(kind, [[self.text(depth - 1), [self.blocks(depth - 1, 1)]]])
        if kind == "BlockQuote":
            return node(kind, self.blocks(depth - 1))
        if kind == "CodeBlock":
            return node(kind, [attr(r.choice(IDS), "py"), self.word()["c"] + "\n/ " + self.word()["c"]])
        if kind == "Figure":
            return node(kind, [attr(r.choice(IDS)), self.caption(depth), [node("Plain", [node("Image", [attr(), [], [r.choice(["ok.png", "gone.png"]), ""]])])]])
        if kind == "Table":
            size = r.choice([1, 2])
            rows = [[attr(), [[attr(), node("AlignDefault"), 1, 1, self.item(depth)] for _ in range(size)]] for _ in range(3)]
            if r.random() < 0.15:  # a header longer than a page
                rows[0][1][0][4] += [node("Para", [self.word()]) for _ in range(50)]
            caption = self.caption(depth) if r.random() < 0.6 else [None, []]
            column = [node("AlignDefault"), node("ColWidth", 0.9 / size)]
            return node(kind, [attr(r.choice(IDS)), caption, [column] * size, [attr(), rows[:1]], [[attr(), 0, [], rows[1:]]], [attr(), []]])
        return node("Para", self.text(depth))

    def item(self, depth):
        return [node("Plain", self.text(depth - 1))] if self.random.random() < 0.7 else self.blocks(depth - 1)

    def caption(self, depth):
        return [None, [node("Plain", self.text(depth - 1))]]


@pytest.mark.parametrize("kind,seed", [("markdown", 1), ("markdown", 2), ("docx", 3)])
def test_random_documents_lose_nothing(kind, seed, tmp_path):
    document = Document(seed, kind == "docx")
    version = json.loads(subprocess.run(["pandoc", "-t", "json"], input=b"x", capture_output=True, check=True).stdout)["pandoc-api-version"]
    source = {"pandoc-api-version": version, "meta": {}, "blocks": document.blocks(3, 60)}
    (tmp_path / "ok.png").write_bytes(png())
    writer = "docx" if kind == "docx" else "markdown+mark-smart"
    data = subprocess.run(["pandoc", "-f", "json", "-t", writer, "--wrap=none", "-o", "-"], input=json.dumps(source).encode(),
                          cwd=tmp_path, capture_output=True, check=True, timeout=30).stdout
    text, _ = run(kind, data, tmp_path, {"ok.png": png()} if kind == "markdown" else {})
    assert not re.search(r"x[0-9a-f]{24}x", text), "a placeholder is left"
    # Some combinations cannot be written as Markdown: only what Pandoc finds in the file counts.
    plain = subprocess.run(["pandoc", "-f", convert.READERS[kind], "-t", "plain", "--wrap=none"], input=data, capture_output=True, check=True, timeout=30).stdout.decode()
    expected = [w for w in document.words if w in plain]
    assert len(expected) > 300
    if shutil.which("typst"):
        words = pdf_words(tmp_path)
        assert [w for w in expected if w not in words] == []
