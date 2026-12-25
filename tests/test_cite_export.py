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


@pytest.mark.parametrize("title", [r"\input{x}", r"\write18{id}", "^^5cinput", r"\csname input\endcsname", r"\def\a{}", "$x", "a}{b\\"])
def test_code_and_broken_fields_are_refused(title):
    with pytest.raises(cite_export.Unusable):
        cite_export.cited([b"@book{a, title = {" + title.encode() + b"}, year = 2001}"], {"a"})


def test_missing_keys_and_unreadable_files_are_refused():
    for data, key in ((BIB, "nope"), (b"\xff\xfe", "a"), (b"a: {type: book}", "a"), (b'@book{a, url = {x} \\input{y}}', "a")):
        with pytest.raises(cite_export.Unusable):
            cite_export.cited([data], {key})
