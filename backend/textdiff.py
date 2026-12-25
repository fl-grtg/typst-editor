"""difflib's sequence diff without its quadratic cost.

`changes` returns exactly what difflib.SequenceMatcher(None, a, b, autojunk=False) finds: the longest common run (the
earliest one if there are several), then the same on both sides of it. difflib finds a run by comparing every item with
every equal one, which takes minutes for a long text with many blank lines or a table with equal rows. Here a long range
looks its runs up by hash, and difflib only does the short ranges.
"""
from __future__ import annotations

import difflib
import math
import random
from bisect import bisect_left
from collections import Counter
from collections.abc import Iterator

BUDGET = 10_000_000  # items looked at per diff or merge, about 5 seconds; only text made to be slow gets there
PLAIN = 200  # difflib does a range itself up to this many comparisons per item
SHORT = 1000  # items of a range that is quicker to count than to look up
_MOD = (1 << 61) - 1
_BASE = random.randrange(1 << 32, _MOD)  # not guessable, so nobody can craft collisions

Range = tuple[int, int, int, int]


class Work:
    """What is left of the budget. Several diffs can share one; `out` tells that a result is coarser than difflib's."""

    def __init__(self, left: int | None = None) -> None:
        self.left = BUDGET if left is None else left
        self.out = False


class _Runs:
    """Finds equal runs of a given length in two sequences by rolling hash."""

    def __init__(self, a: list[str], b: list[str], work: Work) -> None:
        ids: dict[str, int] = {}
        self.a, self.b = ([ids.setdefault(item, len(ids) + 1) for item in items] for items in (a, b))
        self.ha, self.hb = self._prefixes(self.a), self._prefixes(self.b)
        self.work = work
        self.tables: dict[int, dict[int, list[int]]] = {}  # by window size, see _table

    @staticmethod
    def _prefixes(items: list[int]) -> list[int]:
        out, h = [0], 0
        for item in items:
            h = (h * _BASE + item) % _MOD
            out.append(h)
        return out

    def _table(self, size: int, where: Range) -> tuple[dict[int, list[int]], int]:
        """Where each window of `size` items occurs in b, and its hash factor. A short range gets a table of its own."""
        power = pow(_BASE, size, _MOD)
        if size in self.tables:
            return self.tables[size], power
        j1, j2 = where[2:] if (where[3] - where[2]) * 4 < len(self.b) else (0, len(self.b))
        self.work.left -= 3 * (j2 - j1)  # building costs more than looking up
        at: dict[int, list[int]] = {}
        for j, (start, end) in enumerate(zip(self.hb[j1:max(j1, j2 - size + 1)], self.hb[j1 + size:j2 + 1], strict=True), j1):
            at.setdefault((end - start * power) % _MOD, []).append(j)
        if j2 - j1 == len(self.b):
            if len(self.tables) >= 24:
                self.tables.pop(next(iter(self.tables)))
            self.tables[size] = at
        return at, power

    def _first(self, size: int, where: Range) -> tuple[int, int] | None:
        """The first run of `size` equal items inside the range."""
        i1, i2, j1, j2 = where
        if size > min(i2 - i1, j2 - j1):
            return None
        at, power = self._table(size, where)
        ha = self.ha
        for i in range(i1, i2 - size + 1):
            starts = at.get((ha[i + size] - ha[i] * power) % _MOD)
            if starts:
                k = bisect_left(starts, j1)
                if k < len(starts) and starts[k] + size <= j2:
                    self.work.left -= i - i1
                    return i, starts[k]
        self.work.left -= i2 - i1
        return None

    def _reach(self, i: int, j: int, most: int, back: bool = False) -> int:
        """How many items are equal from (i, j) on, or before it."""
        low, high = 0, most
        while low < high:
            n = (low + high + 1) // 2
            i0, j0 = (i - n, j - n) if back else (i, j)
            power = pow(_BASE, n, _MOD)
            if (self.ha[i0 + n] - self.ha[i0] * power - self.hb[j0 + n] + self.hb[j0] * power) % _MOD:
                high = n - 1
            else:
                low = n
        return low

    def _guess(self, where: Range) -> int:
        """The length of a long run, seen from a few places: the longest one, unless many short runs fill the range."""
        i1, i2, j1, j2 = where
        size = 0
        at, power = self._table(8, (0, 0, 0, len(self.b)))
        for i in range(i1, i2 - 7, max(1, (i2 - i1) // 40)):
            starts = at.get((self.ha[i + 8] - self.ha[i] * power) % _MOD, [])
            for near in (j1 + i - i1, j2 - i2 + i):  # aligned with the start or the end of the range
                k = bisect_left(starts, near)
                for j in starts[max(0, k - 1):k + 1]:
                    if j1 <= j <= j2 - 8:
                        size = max(size, self._reach(i, j, min(i2 - i, j2 - j)) + self._reach(i, j, min(i - i1, j - j1), True))
        self.work.left -= 5000
        return size

    def known(self, where: Range, size: int) -> tuple[int, int, int] | None:
        """The first run of `size` if that is quick to tell. Many equal short runs (blank lines) are found one by one."""
        hit = self._first(size, where) if size in self.tables else None
        return (*hit, size) if hit else None

    def longest(self, where: Range, most: int) -> tuple[int, int, int] | None:
        """(i, j, size) of the longest run in the range; no run is longer than `most`."""
        _, i2, _, j2 = where
        size = self._guess(where)
        while size < most and self.work.left > 0:
            hit = self._first(size + 1, where)
            if not hit:
                break
            size = self._reach(*hit, min(i2 - hit[0], j2 - hit[1]))
        hit = self._first(size, where) if size else None
        return (*hit, size) if hit else None


def changes(a: list[str], b: list[str], work: Work | None = None) -> list[Range]:
    """Changed ranges (i1, i2, j1, j2) in order. Past the budget the rest is matched item by item in linear time."""
    work = work or Work()
    runs: _Runs | None = None
    same: list[tuple[int, int, int]] = []
    todo = [(0, len(a), 0, len(b), len(a))]
    while todo:
        i1, i2, j1, j2, most = todo.pop()
        if i1 == i2 or j1 == j2:
            continue
        run = runs.known((i1, i2, j1, j2), most) if runs and i2 - i1 + j2 - j1 > SHORT else None
        if run and work.left > 0:
            i, j, size = run
            same.append(run)
            todo += [(i1, i, j1, j, size), (i + size, i2, j + size, j2, size)]
            continue
        x, y = a[i1:i2], b[j1:j2]
        work.left -= len(x) + len(y)
        if work.left < 0:
            work.out = True
            same += [(i1 + i, j1 + j, 1) for i, j in _pairs(x, y)]
            continue
        count = Counter(y)
        equal = sum(count[item] for item in x)
        if not equal:
            continue
        if equal * min(equal, len(x), len(y)) <= PLAIN * (len(x) + len(y)):
            same += [(i1 + i, j1 + j, n) for i, j, n in difflib.SequenceMatcher(None, x, y, autojunk=False).get_matching_blocks() if n]
            continue
        runs = runs or _Runs(a, b, work)
        run = runs.longest((i1, i2, j1, j2), most)
        if run is None or a[run[0]:run[0] + run[2]] != b[run[1]:run[1] + run[2]]:  # two hashes collided: as good as never
            work.out = True
            same += [(i1 + i, j1 + j, 1) for i, j in _pairs(x, y)]
            continue
        i, j, size = run
        same.append(run)
        todo += [(i1, i, j1, j, size), (i + size, i2, j + size, j2, size)]
    work.out |= work.left < 0  # also when it ran out in the last search
    out, i, j = [], 0, 0
    for i1, j1, size in [*sorted(same), (len(a), len(b), 0)]:
        if i < i1 or j < j1:
            out.append((i, i1, j, j1))
        i, j = i1 + size, j1 + size
    return out


def unified(a: list[str], b: list[str], before: str, after: str, context: int) -> Iterator[str]:
    """difflib.unified_diff on top of `changes`."""
    def place(start: int, end: int) -> str:
        n = end - start
        return f"{start + 1 if n else start}" + (f",{n}" if n != 1 else "")

    codes, i, j = [], 0, 0
    for i1, i2, j1, j2 in changes(a, b):
        codes += [("equal", i, i1, j, j1)] if i1 > i else []
        codes.append(("replace" if i1 < i2 and j1 < j2 else "delete" if i1 < i2 else "insert", i1, i2, j1, j2))
        i, j = i2, j2
    if not codes:
        return
    codes += [("equal", i, len(a), j, len(b))] if i < len(a) else []
    matcher = difflib.SequenceMatcher(None, "", "")
    matcher.opcodes = codes  # type: ignore[attr-defined]  # it only groups them
    yield f"--- {before}\n"
    yield f"+++ {after}\n"
    for group in matcher.get_grouped_opcodes(context):
        yield f"@@ -{place(group[0][1], group[-1][2])} +{place(group[0][3], group[-1][4])} @@\n"
        for tag, i1, i2, j1, j2 in group:
            if tag == "equal":
                yield from (" " + line for line in a[i1:i2])
            else:
                yield from ("-" + line for line in a[i1:i2])
                yield from ("+" + line for line in b[j1:j2])


def solid(a: list[str], b: list[str], ranges: list[Range]) -> list[Range]:
    """The changes, joined where only a chance match separates them. In a table with few different values the cells of one row
    also match another one, and what is put next to them lands in the wrong row. So equal items count when they hold more
    information than such a match among all places has (log2 of a times b), or an item found once on both sides. Separators and
    blank lines say nothing: every row has them."""
    if len(ranges) < 2:
        return ranges
    in_a, in_b = Counter(a), Counter(b)
    enough = math.log2(len(a) * len(b))
    worth = {item: 0.0 if not any(map(str.isalnum, item)) else enough if n == in_b[item] == 1 else math.log2(len(a) / n) for item, n in in_a.items()}
    out = ranges[:1]
    for i1, i2, j1, j2 in ranges[1:]:
        weight = 0.0
        for item in a[out[-1][1]:i1]:
            weight += worth[item]
            if weight >= enough:
                out.append((i1, i2, j1, j2))
                break
        else:
            out[-1] = (out[-1][0], i2, out[-1][2], j2)
    return out


def ends(a: list[str], b: list[str]) -> tuple[int, int]:
    """How many items are equal at the start, and after that at the end."""
    top, end = 0, min(len(a), len(b))
    while top < end and a[top] == b[top]:
        top += 1
    low = 0
    while low < end - top and a[-1 - low] == b[-1 - low]:
        low += 1
    return top, low


def _rising(pairs: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """The longest chain of pairs that rises on both sides; the first sides rise already."""
    tails: list[int] = []  # per chain length: its smallest second side, and the pair that ends it
    last: list[int] = []
    before = []
    for n, (_, j) in enumerate(pairs):
        k = bisect_left(tails, j)
        tails[k:k + 1], last[k:k + 1] = [j], [n]
        before.append(last[k - 1] if k else -1)
    chain, n = [], last[-1] if last else -1
    while n >= 0:
        chain.append(pairs[n])
        n = before[n]
    return chain[::-1]


def _pairs(a: list[str], b: list[str]) -> list[tuple[int, int]]:
    """Equal items (i, j), rising on both sides, in linear time: first those found once on both sides, so that blank lines
    cannot lead astray. Between them it goes on at the nearest place where three items are equal again (rows that repeat would
    look shifted otherwise), and where there is none with the n-th occurrences."""
    in_a, in_b = Counter(a), Counter(b)
    at = {item: j for j, item in enumerate(b) if in_b[item] == 1}
    out: list[tuple[int, int]] = []
    i1 = j1 = 0
    for i2, j2 in [*_rising([(i, at[item]) for i, item in enumerate(a) if in_a[item] == 1 and item in at]), (len(a), len(b))]:
        x, y = a[i1:i2], b[j1:j2]
        top, low = ends(x, y)
        out += [(i1 + n, j1 + n) for n in range(top)]
        i, j, end_x, end_y = top, top, len(x) - low, len(y) - low
        while i < end_x and j < end_y:
            if x[i] == y[j]:
                out.append((i1 + i, j1 + j))
                i, j = i + 1, j + 1
                continue
            skip = next(((n, d - n) for d in range(1, 25) for n in range(d + 1) if i + n < end_x and j + d - n < end_y
                         and x[i + n] == y[j + d - n] and x[i + n:i + n + 3] == y[j + d - n:j + d - n + 3]), None)
            if not skip:
                break
            i, j = i + skip[0], j + skip[1]
        places: dict[str, list[int]] = {}
        for n in range(end_y - 1, j - 1, -1):
            places.setdefault(y[n], []).append(n)
        rest = [(n, places[x[n]].pop()) for n in range(i, end_x) if places.get(x[n])]
        out += [(i1 + n, j1 + m) for n, m in _rising(rest)]
        out += [(i2 - n, j2 - n) for n in range(low, 0, -1)]
        if i2 < len(a) or j2 < len(b):
            out.append((i2, j2))
        i1, j1 = i2 + 1, j2 + 1
    return out
