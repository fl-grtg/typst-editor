"""The fast diff finds what difflib finds, and a merge never keeps less than one built on plain difflib."""
import difflib
import random
import re

import pytest
from pycrdt import Doc, Text

from backend import mcp_review, sync, textdiff

WORDS = "Kunde kauft Brot Milch heute morgen Größe Straße 😀 naïve e\u0301 wieder und der die das ein kleiner Wald".split()


def plain_changes(a: list, b: list) -> list:
    return [op[1:] for op in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes() if op[0] != "equal"]


def plain_spans(old: str, new: str, budget: int = 10_000_000) -> list:
    """The changed words of a merge as difflib alone finds them: lines first, then the words of each changed block."""
    a, b = old.splitlines(True), new.splitlines(True)
    pos = [0]
    for line in a:
        pos.append(pos[-1] + len(line))
    out = []
    for i1, i2, j1, j2 in plain_changes(a, b):
        o, n, at = old[pos[i1]:pos[i2]], "".join(b[j1:j2]), pos[i1]
        pre = 0
        while pre < min(len(o), len(n)) and o[pre] == n[pre]:
            pre += 1
        suf = 0
        while suf < min(len(o), len(n)) - pre and o[-1 - suf] == n[-1 - suf]:
            suf += 1
        o, n, at = o[pre:len(o) - suf], n[pre:len(n) - suf], at + pre
        x, y = (re.findall(r"\w+|\s+|.", t, re.S) for t in (o, n))
        budget -= len(x) * len(y)
        if budget < 0:
            out.append((at, at + len(o), n))
            continue
        starts = [0]
        for token in x:
            starts.append(starts[-1] + len(token))
        out += [(at + starts[p1], at + starts[p2], "".join(y[q1:q2])) for p1, p2, q1, q2 in plain_changes(x, y)]
    return out


def plain_merge(base: str, ours: str, theirs: str) -> str:
    if ours == base or theirs == ours:
        return theirs
    if theirs == base:
        return ours
    mine, out = plain_spans(base, ours), ours
    for ts, te, new in reversed(plain_spans(base, theirs)):
        if any(max(ts, ms) < min(te, me) or (ts == te and ms <= ts <= me) or (ms == me and ts <= ms <= te) for ms, me, _ in mine):
            continue
        d = sum(len(n) - (me - ms) for ms, me, n in mine if me <= ts)
        out = out[:ts + d] + new + out[te + d:]
    return out


def make_case(r: random.Random, size: int) -> tuple[str, str, str, list[str]]:
    """(base, ours, theirs, marks): a text of about `size` characters edited on both sides; each live edit leaves a mark."""
    kind = r.choice(["prose", "prose", "dense", "csv", "equal"])
    end = r.choice(["\n", "\n", "\r\n"])
    blocks: list[str] = []
    length = 0
    while length < size:
        if kind == "csv":
            block = f"{r.randint(1, 5)};{r.randint(1, 3)};{r.randint(1, 4)}"
        elif kind == "equal":
            block = "1;2;3"
        else:
            block = " ".join(r.choice(WORDS) for _ in range(r.randint(3, 90)))
        blocks.append(block)
        length += len(block) + 2
    glue = end * 2 if kind == "prose" else end

    def edit(items: list[str], n: int, mark: str) -> list[str]:
        items = items[:]
        for k in range(n):
            i, how, new = r.randrange(len(items)), r.random(), f"{mark}{k}"
            if how < 0.5:
                words = items[i].split(" ")
                words.insert(r.randint(0, len(words)), new)
                items[i] = " ".join(words)
            elif how < 0.7:
                items.insert(i, f"{new} neu")
            elif how < 0.8:
                items[i] = new
            elif how < 0.9 and len(items) > 9:
                del items[i]
            else:
                items.insert(r.randrange(len(items)), items.pop(i))
        return items

    ours = edit(blocks, r.choice([1, 3, 12]), "Schreiber")
    if r.random() < 0.6 and kind in ("prose", "dense"):  # a term renamed in neighbouring paragraphs or everywhere
        start = r.choice([0, r.randrange(len(ours))])
        for i in range(start, min(len(ours), start + r.choice([3, 30, len(ours)]))):
            ours[i] = ours[i].replace("Kunde", "Gast")
    theirs = edit(blocks, r.choice([1, 3, 6]), "Live")
    last = r.choice(["", end])
    base, one, two = (glue.join(items) + last for items in (blocks, ours, theirs))
    return base, one, two, re.findall(r"(?:Live|Schreiber)\d+", one + "\n" + two)


def check_merge(case: tuple[str, str, str, list[str]]) -> bool:
    base, ours, theirs, marks = case
    got, want = sync.merge3(base, ours, theirs), plain_merge(base, ours, theirs)
    lost = [m for m in marks if m in want and m not in got]
    assert not lost, (lost, len(base))
    return got == want


def test_changes_are_those_of_difflib(monkeypatch):
    r = random.Random(7)
    for n in range(400):
        monkeypatch.setattr(textdiff, "PLAIN", (0, 1, 200)[n % 3])
        monkeypatch.setattr(textdiff, "SHORT", (0, 1000)[n % 2])
        kinds = r.choice([2, 3, 10, 1000])
        a = [str(r.randrange(kinds)) for _ in range(r.randint(0, r.choice([8, 60, 300])))]
        if r.random() < 0.4:
            a = [x for item in a for x in (item, "")]
        b = a[:]
        for _ in range(r.randint(0, 12)):
            i, size = r.randint(0, len(b)), r.randint(0, 8)
            b[i:i + size] = r.choice([[], b[:size], [str(r.randrange(kinds)) for _ in range(size)]])
        assert textdiff.changes(a, b) == plain_changes(a, b), (a, b)
        # Out of budget anywhere on the way, the ranges still describe the same edit.
        out, at = [], 0
        for i1, i2, j1, j2 in textdiff.changes(a, b, textdiff.Work(r.randint(0, 2000))):
            out += a[at:i1] + b[j1:j2]
            at = i2
        assert out + a[at:] == b


def test_unified_diff_is_that_of_difflib():
    r = random.Random(3)
    for _ in range(300):
        a = [r.choice("abcdefgh") + "\n" for _ in range(r.randint(0, 30))]
        b = a[:]
        for _ in range(r.randint(0, 4)):
            i = r.randint(0, len(b))
            b[i:i + r.randint(0, 3)] = [r.choice("abxyz") + "\n" for _ in range(r.randint(0, 3))]
        n = r.randint(0, 4)
        assert list(textdiff.unified(a, b, "x", "y", n)) == list(difflib.unified_diff(a, b, "x", "y", n=n))


def test_a_merge_is_the_one_difflib_alone_gives():
    r = random.Random(11)
    same = sum(check_merge(make_case(r, 5000)) for _ in range(60))
    assert same > 40  # the others had a clash, or a false one: check_merge looks that no text is missing


def test_a_term_renamed_throughout_keeps_a_live_sentence():
    r = random.Random(2)
    paragraphs = [f"Abschnitt {i}. Der Kunde " + " ".join(r.choice(WORDS) for _ in range(60)) for i in range(500)]
    base = "\n\n".join(paragraphs) + "\n"
    write = base.replace("Kunde", "Gast")
    live = base.replace(paragraphs[250], paragraphs[250] + " Live getippt.")
    merged = sync.merge3(base, write, live)
    assert "Live getippt." in merged and "Kunde" not in merged
    assert len(merged) == len(write) + len(" Live getippt.")


@pytest.mark.parametrize("row", [lambda r: f"{r.randint(1, 5)};{r.randint(1, 3)}\n", lambda r: "1;2;3\n"])
def test_a_live_row_between_two_written_rows_of_a_long_table_stays(row):
    r = random.Random(4)
    rows = [row(r) for _ in range(20_000)]
    write, live = rows[:], rows[:]
    write[3], write[-4], live[10_000] = "oben\n", "unten\n", "live\n"
    merged = sync.merge3("".join(rows), "".join(write), "".join(live)).splitlines()
    assert [line for line in merged if line.isalpha()] == ["oben", "live", "unten"]


def test_a_merge_out_of_budget_keeps_both_texts():
    r = random.Random(6)
    for _ in range(40):
        base, ours, theirs, _ = make_case(r, 5000)
        ours, theirs = ours + " Unserende", theirs + " Derenende"
        merged = sync.merge3(base, ours, theirs, textdiff.Work(0))
        for mark in re.findall(r"Live\d+", theirs) + [" Unserende", " Derenende"] + re.findall(r"Schreiber\d+", ours):
            assert mark in merged, mark


class Counted(list):
    """A list that counts how often an item is read."""
    reads = 0

    def __getitem__(self, key):
        Counted.reads += len(range(*key.indices(len(self)))) if isinstance(key, slice) else 1
        return list.__getitem__(self, key)


@pytest.mark.parametrize("budget", [100_000, 1_000_000])
def test_the_budget_bounds_the_work(monkeypatch, budget):
    """A short table row changed everywhere: many small matches far inside a long range."""
    r = random.Random(3)
    prefixes = textdiff._Runs._prefixes
    monkeypatch.setattr(textdiff._Runs, "_prefixes", staticmethod(lambda items: Counted(prefixes(items))))
    a = re.findall(r"\w+|\W", "".join(f"{r.randint(1, 9)};{r.randint(1, 99)};{r.choice(WORDS)}\n" for _ in range(6000)))
    b = [x for item in a for x in ((";", "7", "\n") if item == "\n" else (item,))]
    Counted.reads = 0
    textdiff.changes(a, b, textdiff.Work(budget))
    assert Counted.reads < 8 * (budget + len(a) + len(b))


def test_a_new_column_keeps_a_live_edit():
    r = random.Random(3)
    rows = [f"{r.randint(1, 9)};{r.randint(1, 99999)};{r.choice(WORDS)}\n" for _ in range(3000)]
    write = "".join(row[:-1] + f";{r.randint(1, 9)}\n" for row in rows)
    live = rows[:]
    live[1500] = "Live" + live[1500]
    merged = sync.merge3("".join(rows), write, "".join(live))
    assert merged.replace("Live", "") == write and merged.count("Live") == 1
    one = "ja nein " * 2000  # one long line is no table
    assert sync.merge3(one, one.replace("ja", "doch"), one + "Live").endswith("Live")


@pytest.mark.parametrize("budget", [None, 0])
def test_a_new_column_in_tables_with_separators_in_cells_and_blank_rows(budget):
    rows = [f'{i},"Meier, Anna",{i * 7}\n' for i in range(40)]
    live = rows[:]
    live[20] = '20,"Meier, Berta",140\n'
    for column in (lambda row: "neu," + row, lambda row: row[:-1] + ",neu\n"):
        work = None if budget is None else textdiff.Work(budget)
        assert sync.merge3("".join(rows), "".join(map(column, rows)), "".join(live), work) == "".join(map(column, live))
    for base, ours, theirs in [("é,é\n\n,\ne", ",é,é\n\n,,\nn", "x"), ("1;2\n\n3;4\n", "a;1;2\n\nb;3;4\n", "1;2\n\n3;44\n")]:
        for a, b in ((ours, theirs), (theirs, ours)):
            work = textdiff.Work() if budget is None else textdiff.Work(budget)
            text = base
            for start, end, new in reversed(sync._fine_spans(base, a, work)):
                text = text[:start] + new + text[end:]
            assert text == a and sync.merge3(base, a, b, work)


def test_a_typed_row_and_a_written_one_do_not_grow_a_repeating_table():
    rows = [f"{i % 21};{i % 7};wert {i % 3}\n" for i in range(20_000)]
    write, live = rows[:], rows[:]
    write[3_000:3_000] = ["geschrieben\n"]
    live[12_000:12_000] = ["getippt\n"]
    want = live[:]
    want[3_000:3_000] = ["geschrieben\n"]
    assert sync.merge3("".join(rows), "".join(write), "".join(live)) == "".join(want)


def test_out_of_budget_no_text_lands_inside_a_word():
    base = "a\n" + "4;3;1\n1;2;2\n" * 3
    ours, theirs = base.replace("4;3;1", "Schreiber1", 1), base.replace("4;3;1", "Live1", 1)
    merged = sync.merge3(base, ours, theirs, textdiff.Work(0))
    assert "Schreiber1" in merged and "Live1" in merged
    r = random.Random(5)
    for _ in range(3000):
        old = "".join(r.choice("aaab ;") for _ in range(r.randint(0, 25)))
        cuts = sorted(r.randint(0, len(old)) for _ in range(2 * r.randint(0, 5)))
        spans = [(s, e, r.choice(["", "x", "x y"])) for s, e in zip(cuts[::2], cuts[1::2], strict=True)]
        texts = []
        for some in (spans, sync._whole_words(old, spans)):
            text = old
            for s, e, new in reversed(some):
                text = text[:s] + new + text[e:]
            texts.append(text)
        assert texts[0] == texts[1]
        assert not any(re.search(r"\w\Z", old[:n]) and re.match(r"\w", old[n:]) for s, e, _ in sync._whole_words(old, spans) for n in (s, e))


def test_text_typed_during_a_save_stays_at_its_place():
    base = "Der Kunde kommt.\n\nDer Kunde kauft Brot.\n\nDer Kunde geht.\n"
    server, peer = Doc(), Doc()
    text = server.get("typst", type=Text)
    text.insert(0, base)
    peer.apply_update(server.get_update())
    typed = peer.get("typst", type=Text)
    typed.insert(base.index("Brot.") + 5, " und Butter")
    sync.apply_spans(text, base, sync.text_spans(base, base.replace("Kunde", "Gast")))
    server.apply_update(peer.get_update())
    assert str(text) == "Der Gast kommt.\n\nDer Gast kauft Brot. und Butter\n\nDer Gast geht.\n"


def test_hunks_of_a_long_table_stay_unique():
    r = random.Random(8)
    rows = [f"{r.randint(1, 5)};{r.randint(1, 3)}\n" for _ in range(20_000)]
    new = [f"neu {i}\n" if i % 40 == 0 else row for i, row in enumerate(rows)]
    base, at, out = "".join(rows), 0, ""
    for hunk in mcp_review.hunks(base, "".join(new)):
        assert base.count(hunk["old_string"]) == 1
        start = base.index(hunk["old_string"])
        out += base[at:start] + hunk["new_string"]
        at = start + len(hunk["old_string"])
    assert out + base[at:] == "".join(new)


@pytest.mark.parametrize("seed", range(4))
@pytest.mark.parametrize("budget", [None, 0])
def test_a_live_cell_stays_in_its_row_when_the_write_adds_a_column_and_moves_rows(monkeypatch, seed, budget):
    """One row removed and one added: as many rows as before, but those between are not at the same place."""
    r = random.Random(seed)
    rows = [[str(r.randint(0, 9999)) for _ in range(3)] for _ in range(300)]
    live, extra = [row[:] for row in rows], [str(r.randint(0, 3)) for _ in rows]
    live[150][1] = "LIVE"

    def text(table: list) -> str:
        return "".join(";".join(row) + "\n" for row in table)

    def written(table: list) -> str:
        table = [row + [new] for row, new in zip(table, extra, strict=True)]
        return text(table[:40] + table[41:260] + [["7", "8", "9", "5"]] + table[260:])

    work = None if budget is None else textdiff.Work(budget)
    assert sync.merge3(text(rows), written(rows), text(live), work) == written(live)
    # Changed all over: the cell may go, but never to another row.
    monkeypatch.setattr(sync, "PAIRED", 100_000)
    noise = "".join(";".join(str(r.randint(0, 3)) for _ in range(4)) + "\n" for _ in rows)
    merged = sync.merge3(text(rows), noise, text(live), None if budget is None else textdiff.Work(budget)).splitlines()
    assert all("LIVE" not in line or line == ";".join(live[150]) for line in merged)


@pytest.mark.parametrize(("base", "ours", "theirs", "right"), [
    ("0;1;2\n9;3;4\n0;20;5;6\n", "0;1;2\n9;3;4\n0;16;5;6\n", "0;1;2\n0;20;5;6\n", "0;1;2\n0;16;5;6\n"),
    ("eine Zeile\nweg damit\nein Kunde\n", "eine Zeile\nweg damit\nein Gast\n", "eine Zeile\nein Kunde\n", "eine Zeile\nein Gast\n"),
    ("a;b;c\nd;e;f\n", "a;b;c;neu\nd;e;f\n", "a;b;LIVE\nd;e;f\n", "a;b;LIVE;neu\nd;e;f\n"),
])
def test_a_linear_merge_changes_no_neighbouring_word(base, ours, theirs, right):
    assert sync.merge3(base, ours, theirs, textdiff.Work(0)) == right
    assert sync.merge3(base, theirs, ours, textdiff.Work(0)) == right


def test_a_linear_merge_keeps_both_lines_of_a_clash_whole():
    merged = sync.merge3("1;2\n3;4\n5;6\n", "1;2\n3;S\n5;6\n", "1;2\n3;L\n5;6\n", textdiff.Work(0))
    assert merged == "1;2\n3;S\n3;L\n5;6\n"


def _tables(r: random.Random) -> tuple[str, str, str, str]:
    """(base, write, live, the right merge): both sides changed different rows of a table or different paragraphs."""
    kind = r.choice(["low", "high", "period", "prose"])
    glue, sep = ("\n\n", " ") if kind == "prose" else ("\n", ";")
    rows = [{"low": f"{r.randint(0, 3)};{r.randint(0, 3)};{r.randint(0, 3)}", "high": f"{r.randint(0, 99)};{r.randint(0, 99)}",
             "period": f"{i % 7};{i % 3};wert {i % 2}", "prose": " ".join(r.choice(WORDS) for _ in range(20))}[kind] for i in range(r.choice([8, 40, 120]))]
    picked = r.sample(range(len(rows)), min(len(rows), r.choice([4, 8, 20])))
    sides: list[dict[int, list[str]]] = [{}, {}]
    for n, i in enumerate(picked):
        side, cells, how = n % 3 == 0, rows[i].split(sep), r.random()
        mark = f"{'WL'[side]}{n}x"
        if how < 0.6:
            cells[r.randrange(len(cells))] = mark
        elif how < 0.8:
            cells.insert(r.randint(0, len(cells)), mark)
        sides[side][i] = [sep.join(cells)] if how < 0.8 else [f"{mark}{sep}neu", rows[i]]

    def text(*some: dict[int, list[str]]) -> str:
        changed = {i: new for side in some for i, new in side.items()}
        return glue.join(x for i, row in enumerate(rows) for x in changed.get(i, [row])) + "\n"

    return text(), text(sides[0]), text(sides[1]), text(*sides)


def test_no_live_text_lands_in_another_row_or_inside_a_word():
    """Against a known right merge: a line that nobody wrote is a value in the wrong row, or a glued or doubled word."""
    r = random.Random(12)
    worse = better = 0
    for _ in range(400):
        base, write, live, right = _tables(r)
        written = {line for text in (base, write, live, right) for line in text.splitlines()}
        merged, plain = sync.merge3(base, write, live), plain_merge(base, write, live)
        for text in (merged, sync.merge3(base, write, live, textdiff.Work(0))):
            assert set(text.splitlines()) <= written, (base, write, live)
        worse += plain == right != merged
        better += merged == right != plain
    assert not worse and better > 5


@pytest.mark.parametrize("budget", [None, 0])
def test_a_repeating_table_does_not_grow_when_both_sides_change_many_rows(budget):
    r = random.Random(9)
    rows = [f"{i % 21};{i % 7};wert {i % 3}\n" for i in range(6000)]
    write, live = rows[:], rows[:]
    for side, mark, count in ((write, "S", 300), (live, "L", 10)):
        for n, i in enumerate(sorted(r.sample(range(len(rows)), count), reverse=True)):
            side[i:i + r.choice([0, 1, 1, 2])] = [f"{mark}{n}x\n"]
    base, ours, theirs = "".join(rows), "".join(write), "".join(live)
    merged = sync.merge3(base, ours, theirs, None if budget is None else textdiff.Work(budget))
    assert abs(len(merged) - (len(ours) + len(theirs) - len(base))) < 500
    assert not {x for x in write + live if x[0] in "SL"} - set(merged.splitlines(True))


def test_a_cell_put_into_a_row_the_write_removes_does_not_land_in_the_next():
    merged = sync.merge3("9;8\n1;1\n7;6\n", "9;8\n7;6\n", "9;8\nL;1;1\n7;6\n", textdiff.Work(0))
    assert merged == "9;8\nL;1;1\n7;6\n"


def test_a_clash_in_one_long_line_does_not_double_the_line():
    line = "ja nein " * 2000
    merged = sync.merge3(line, line.replace("nein", "S", 1), line.replace("nein", "L", 1), textdiff.Work(0))
    assert merged.startswith("ja S L ") and len(merged) < len(line) + 5


@pytest.mark.parametrize(("base", "write", "live", "right"), [
    ("", "written", "typed", "written typed"),
    ("a b", "a W b", "a typed b", "a W typed b"),
    ("one\ntwo\n", "one W\ntwo\n", "one typed words\ntwo\n", "one W typed words\ntwo\n"),
    ("one\n", "one\nW\n", "one\ntyped line\n", "one\nW\ntyped line\n"),
    ("one", "one W", "one\n", "one W\n"),
    ("the old cat", "the new cat", "the old typed cat", "the new typed cat"),
    ("say hel", "say hel W", "say hello there you", "say hello there you W"),  # saved in the middle of a word
    ("say hel", "say help", "say hello there you", "say help\nsay hello there you\n"),
    ("a\nb\nc\n", "a\nc\n", "a\nb typed\nc\n", "a\nb typed\nc\n"),
    ("a b c", "a X c", "a Y with more words c", "a X c\na Y with more words c\n"),
    ("a", "a hello world", "a hello", "a hello world"),  # the write was made from a text that had the typing already
    ("a", "a hello", "a hello world", "a hello world"),
    ("T\n", "T\nHallo Welt.\n\n", "T\nHallo Welt. Ich bin da.\n", "T\nHallo Welt. Ich bin da.\n\n"),
    ("T\r\n", "T\r\nDer Hund\r\n", "T\r\nDer Hund bellt\r\n", "T\r\nDer Hund bellt\r\n"),
    ("I.\nHello\n", "I!\nHello world, how a\n", "I.\nHello world, how are you\n", "I!\nHello world, how a\nHello world, how are you\n"),
    ("T\n\n= B\n", "T\n\n$ a = b $\n\n= B\n", "T\n\n$ c = d $\n\n= B\n", "T\n\n$ a = b $\n\n$ c = d $\n\n= B\n"),
    ("T\n", "T\nSiehe *hier*\n", "T\n*Wichtig:* lesen\n", "T\nSiehe *hier*\n*Wichtig:* lesen\n"),
    ("T\n", "T\n```\na\n```\n", "T\n```\nb\n```\n", "T\n```\na\n```\n```\nb\n```\n"),
    ("T\n", "T\nSiehe Brot\n", "T\nBrot ist gut\n", "T\nSiehe Brot\nBrot ist gut\n"),
    ("Der Hund", "Der Hund\n\nNeuer Absatz.\n", "Der Hund bellt laut.", "Der Hund bellt laut.\n\nNeuer Absatz.\n"),
    ("n\n1,5\n2,6\n", "n,o\n1,5,7\n2,6,8\n", "n\n1,5.25\n2,6\n", "n,o\n1,5.25,7\n2,6,8\n"),  # a new column
    ('1,"a"\n', '1,"a","x"\n', '1,"a b"\n', '1,"a b","x"\n'),
    ("Der Hund", "Der Hund\n\nNeu.\n", "Der Hund, der bellt.", "Der Hund, der bellt.\n\nNeu.\n"),
    ("T\nHund\n", "T\nHund bellt und \n", "T\nHund bellt und renn\n", "T\nHund bellt und renn\n"),  # saved after a space
    ("a b\n", "a b W\n", "a L b\n typed", "a L b W\n typed"),
    ("1;Meier\n", "1;Meier;Wien\n", "1;Meier Anna\n", "1;Meier Anna;Wien\n"),
    ("[d]", "[d], [y]", "[d e f]", "[d e f], [y]"),
    ("#v(1)", "#v(1.5)", "#v(1.25em)", "#v(1.5)"),  # one number changed on both sides
    ("#f()", "#f(b: 1)", "#f(c: 2, d: 3)", "#f(b: 1, c: 2, d: 3)"),
    ("the cat", "the dog", "the cats", "the dog"),  # one word changed on both sides
    ("1;2\n", "1;2;W\n", "1;2;L\n", "1;2;W\n1;2;L\n"),
])
def test_text_typed_right_next_to_a_write_stays(base, write, live, right):
    assert sync.merge3(base, write, live) == right


@pytest.mark.parametrize("budget", [None, 0])
def test_no_typed_word_is_lost_near_a_write(budget):
    r = random.Random(13)
    for _ in range(3000):
        words = [r.choice(WORDS) + r.choice([" ", " ", ". ", "\n", "\n\n"]) for _ in range(r.choice([0, 1, 5, 20]))]
        spot = r.randint(0, len(words))
        sides = []
        for mark in "WL":
            side = words[:]
            for k in range(r.randint(1, 3)):
                i = max(0, min(len(side), spot + r.randint(-2, 2)))
                side[i:i + r.choice([0, 0, 1, 3])] = [f"{mark}{k}{n} " for n in range(r.randint(2, 4))] + r.choice([[], ["\n"]])
            sides.append("".join(side))
        merged = sync.merge3("".join(words), *sides, None if budget is None else textdiff.Work(budget))
        assert set(re.findall(r"[WL]\d+", " ".join(sides))) <= set(re.findall(r"[WL]\d+", merged)), (words, sides)
