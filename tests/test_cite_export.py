"""The .bib file of a LaTeX export: only cited entries, and nothing in them that LaTeX would run."""
import pytest

from backend.services import cite_export

BIB = rb"""@string{ams = "AMS & Co"}
@book{a, title = {Costs 100% & {More} \'e $x_1$ a_b #1}, author = {M{\"u}ller, A.}, publisher = ams, file = {C:\x}, year = 2001}
@incollection{b, title = {Part}, crossref = {a}, url = {https://x.org/a_b%20c}, month = jan}
@book{c, title = {Not cited}}
"""


def test_only_cited_entries_and_their_parents():
    out = cite_export.cited([BIB], {"b"})
    assert "@book{a," in out and "@incollection{b," in out and "Not cited" not in out and "file" not in out
    assert r"title = {Costs 100\% \& {More} \'e $x_1$ a\_b \#1}" in out
    assert "publisher = {AMS \\& Co}" in out and "url = {https://x.org/a_b%20c}" in out and "month = jan" in out
    assert "Not cited" in cite_export.cited([BIB], set(), everything=True)


def test_definitions_and_months():
    bib = b"""@string{pub = "Clar" # {endon {Press}}} @string(inc = " Inc")
@book{a, title = {pub}, publisher = pub # inc, month = {March}, year = 2001}
@book{b, title = "inc", month = "1~" # feb, year = 2002}"""
    out = cite_export.cited([bib], {"a", "b"})
    assert "publisher = {Clarendon {Press} Inc}" in out and "title = {pub}" in out and "title = {inc}" in out
    assert "month = mar," in out and "month = {1~feb}" in out


def test_definitions_cannot_grow_without_end():
    bib = "@string{a0 = {xxxxxxxxxx}}" + "".join(f"@string{{a{n + 1} = a{n} # a{n}}}" for n in range(60))
    with pytest.raises(cite_export.Unusable):
        cite_export.cited([bib.encode() + b"@book{a, title = a60}"], {"a"})


@pytest.mark.parametrize("title", [r"\@input{x}", r"\@@end", r"\input{x}", r"\write18{id}", "^^5cinput", r"\csname input\endcsname", r"\def\a{}", r"\href{run:calc.exe}{x}", r"\url|run:calc.exe|", "$x", "a}{b\\"])
def test_code_and_broken_fields_are_refused(title):
    with pytest.raises(cite_export.Unusable):
        cite_export.cited([b"@book{a, title = {" + title.encode() + b"}, year = 2001}"], {"a"})


def test_missing_keys_and_unreadable_files_are_refused():
    for data, key in ((BIB, "nope"), (b"\xff\xfe", "a"), (b"a: {type: book}", "a"), (b'@book{a, url = {x} \\input{y}}', "a"),
                      (b"@book{a, url = {run:calc.exe}}", "a"), (b"@book{a, url = {file:///C:/a.exe}}", "a"), (b"@book{a, eprint = {run:calc.exe}}", "a")):
        with pytest.raises(cite_export.Unusable):
            cite_export.cited([data], {key})
