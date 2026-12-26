"""Reading TeX: tokens, balanced groups and optional arguments."""
from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any

TOKEN = re.compile(r"\\(?:[A-Za-z@]+|.|\Z)|[{}$^_&~%]|[^\\{}$^_&~%]+", re.DOTALL)
_BRACE = re.compile(r"\\.|[{}]", re.DOTALL)
_BRACKET = re.compile(r"\\.|[{}\]]", re.DOTALL)
_SPACE = re.compile(r"[^\S\n]*(?:\n[^\S\n]*(?!\n))?")  # not over an empty line, which ends the paragraph
_VERBATIM = r"verbatim|Verbatim|lstlisting|minted|alltt|comment|filecontents"
_COMMENT = re.compile(  # what is no comment comes first; a comment takes its line break with it, but not an empty line
    rf"(\\begin\{{((?:{_VERBATIM})\*?)\}}.*?\\end\{{\2\}}|\\(?:url|href|path|nolinkurl)\s*\{{[^{{}}\n]*\}}|\\verb\*?([^\sA-Za-z*]).*?\3|\\.)|%[^\n]*(?:\n[ \t]*(?!\n))?", re.DOTALL)


_COMMAND_END = re.compile(r"(?<!\\)(?:\\\\)*\\[A-Za-z@]+$")


def glue(parts: Iterable[str]) -> str:
    """Joined texts of different origin. In TeX the name of a command ends where its text ends: \\bfseries and "not" stay two things."""
    out: list[str] = []
    last = ""
    for part in parts:
        if part:
            if (part[0] == "@" or part[0].isascii() and part[0].isalpha()) and _COMMAND_END.search(last, max(0, len(last) - 100)):
                out.append(" ")
            out.append(part)
            last = part
    return "".join(out)


class TooComplex(Exception):
    """The text needs more steps or more space than any real document."""


def without_comments(text: str) -> str:
    return _COMMENT.sub(lambda m: ("" if m[2] and m[2].startswith(("comment", "filecontents")) else m[1]) if m[1] else "", text.replace("\r\n", "\n"))


class Reader:
    """A stack of texts, so that the text of a macro can be read before what follows it."""

    def __init__(self, text: str) -> None:
        self.stack: list[list[Any]] = [[text, 0]]

    def push(self, text: str) -> None:
        self.stack.append([text, 0])

    def _top(self) -> list[Any]:
        while len(self.stack) > 1 and self.stack[-1][1] >= len(self.stack[-1][0]):
            self.stack.pop()
        return self.stack[-1]

    def _join(self) -> bool:
        """What we look for goes on in the text below."""
        if len(self.stack) < 2:
            return False
        text, pos = self.stack.pop()
        below = self.stack[-1]
        self.stack[-1] = [glue((text[pos:], below[0][below[1]:])), 0]
        return True

    def token(self) -> str:
        top = self._top()
        m = TOKEN.match(top[0], top[1])
        if not m:
            return ""
        top[1] = m.end()
        return m[0]

    def space(self) -> str:
        found = ""
        while True:
            top = self._top()
            m = _SPACE.match(top[0], top[1])
            assert m  # it matches no space, too
            found += m[0]
            top[1] = m.end()
            if top[1] < len(top[0]) or len(self.stack) == 1:
                return found

    def peek(self, n: int = 1) -> str:
        top = self._top()
        return top[0][top[1]:top[1] + n]

    def star(self) -> bool:
        if self.peek() != "*":
            return False
        self._top()[1] += 1
        return True

    def word(self, *words: str) -> bool:
        """Take one of these words, after spaces."""
        text, start = self._top()
        found = re.compile(rf"\s*(?:{'|'.join(words)})").match(text, start)
        if found:
            self._top()[1] = found.end()
        return bool(found)

    def _until(self, pattern: re.Pattern[str], end: str) -> str | None:
        """The text from here to `end` outside of inner groups; the reader stands behind it. None: there is no end."""
        while True:
            top = self._top()
            text, start = top
            depth = 0
            for m in pattern.finditer(text, start):
                if m[0] == end and not depth:
                    top[1] = m.end()
                    return text[start:m.start()]
                depth += {"{": 1, "}": -1}.get(m[0], 0)
                if depth < 0:
                    return None
            if not self._join():
                return None

    def group(self) -> str:
        """The content of the group that starts here; the reader stands behind the brace that opens it."""
        found = self._until(_BRACE, "}")
        if found is None:  # never closed
            top = self._top()
            found, top[1] = top[0][top[1]:], len(top[0])
        return found

    def arg(self) -> str:
        """A mandatory argument: a group, or one token without braces."""
        space = self.space()
        if self.peek() == "{":
            self._top()[1] += 1
            return self.group()
        if self.peek() in ("", "}", "\n"):
            top = self._top()
            top[1] -= len(space) if top[1] >= len(space) else 0
            return ""
        if self.peek() == "\\":
            return self.token()
        top = self._top()
        top[1] += 1
        return top[0][top[1] - 1]

    def opt(self) -> str | None:
        """An optional argument in brackets."""
        self._top()
        before = [list(t) for t in self.stack[-1:]]
        space = self.space()
        if self.peek() == "[":
            self._top()[1] += 1
            found = self._until(_BRACKET, "]")
            if found is not None:
                return found
            self._top()[1] -= 1
        if space:
            if self.stack[-1][0] is before[0][0]:
                self.stack[-1][1] = before[0][1]
            else:
                self.push(space)
        return None

    def environment(self, name: str) -> str:
        """The content after \\begin{name}; the reader stands behind its \\end."""
        while True:
            top = self._top()
            text, start = top
            depth = 0
            for m in re.finditer(r"\\(begin|end)\s*\{" + re.escape(name) + r"\}", text[start:] if start else text):
                if m[1] == "end":
                    if not depth:
                        top[1] = start + m.end()
                        return text[start:start + m.start()]
                    depth -= 1
                else:
                    depth += 1
            if not self._join():
                top[1] = len(text)
                return text[start:]

    def until(self, end: str) -> str:
        """The text of a formula that ends with `end`, which is ignored inside of braces."""
        pattern = re.compile(r"\\.|[{}]|\$\$?", re.DOTALL) if end == "$$" else re.compile(r"\\.|[{}$]", re.DOTALL)
        found = self._until(pattern, end)
        if found is None:  # never closed: up to the end of the paragraph
            top = self._top()
            stop = top[0].find("\n\n", top[1])
            stop = len(top[0]) if stop < 0 else stop
            found, top[1] = top[0][top[1]:stop], stop
        return found
