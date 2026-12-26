"""The part of the LaTeX import before Pandoc: macros, limits and the bibliography."""
import json
import re
import subprocess
import sys

import pytest

from backend.convert_tex import TOO_COMPLEX, WORKER
from backend.latex.bibliography import bibliography
from backend.latex.project import rewrite
from backend.latex.scan import TooComplex

KEY = "x" + "0" * 24 + "i"


def run(body, texts=None, head="", main="main.tex", **pictures):
    source = f"\\documentclass{{article}}{head}\\begin{{document}}{body}\\end{{document}}"
    return rewrite({"main": main, "texts": {main: source, **(texts or {})}, "pictures": pictures, "key": KEY, "unwrap": []})


def formulas(out):
    return [i["tex"] for i in out["items"] if i["type"] == "math"]


def test_macros_are_expanded():
    out = run(r"$\R^n \norm{x} \v3 \pair[c]{d}$ \A{} \ifdraft no\else yes\fi", head=r"""
        \newcommand{\R}{\mathbb{R}} \DeclarePairedDelimiter{\norm}{\lVert}{\rVert} \def\v#1{v_{#1}} \newcommand{\pair}[2][a]{(#1,#2)} \newif\ifdraft
        \newcommand\A{alpha \emph{beta}}""")
    assert formulas(out) == [r"\mathbb{R}^n \lVert x \rVert v_{3} (c,d)"]
    assert "alpha \\emph{beta}" in out["tex"] and "yes" in out["tex"] and " no" not in out["tex"]


def test_a_brace_before_rows_becomes_cases():
    out = run(r"""\[ \left\{ \begin{aligned} & a, && x \\ & b, && y \end{aligned} \right. \] \[ \left\{\begin{aligned} a \\ b \end{aligned}\right. \] \[ \begin{cases} & c, x \\ & d, y \end{cases} \]""")
    two, one, own = (re.sub(" +", " ", f) for f in formulas(out))
    assert two == r"\begin{cases} a, & \quad x \\ b, & \quad y \end{cases}"
    assert one == r"\begin{cases} a & \\ b &\end{cases}"
    assert own == r"\begin{cases} c, x & \\ d, y &\end{cases}"


def test_a_proof_command_keeps_its_title():
    out = run(r"\proof{Sketch of it.} One. \proof Two.")
    assert r"\textit{Sketch of it.}" in out["tex"] and r"\textit{Proof.}" in out["tex"] and "Two." in out["tex"]


def test_an_argument_does_not_join_the_command_before_it():
    out = run(r"\wichtig{nicht} \both{\bf}{x} \start{word} $\pdiff{f}{x}$", head=r"""\newcommand{\wichtig}[1]{{\bfseries#1}}\newcommand{\both}[2]{#1#2}
        \newcommand{\start}[1]{\itshape}\newcommand{\pdiff}[2]{\frac{\partial#1}{\partial#2}}""")
    assert r"{\bfseries nicht}" in out["tex"] and r"\bf x" in out["tex"]
    assert formulas(out) == [r"\frac{\partial f}{\partial x}"]


def test_formulas_keep_their_meaning():
    out = run(r"""\begin{eqnarray} a &=& b \\ &\le& c \end{eqnarray} \[ x = \left\{ \begin{array}{ll} 1 & y \\ 2 & z \end{array} \right. \] \[ \begin{array}{rcl} a & = & b \end{array} \]""")
    first, second, third = (re.sub(" +", " ", f) for f in formulas(out))
    assert first == r"\begin{eqnarray*}a & = b \\ & \le c\end{eqnarray*}"
    assert second.startswith(r"x = \begin{cases}") and r"1 &\quad y" in second
    assert third == r"\begin{array}{rcl} a & = b \end{array}"


@pytest.mark.parametrize("path", ["../secret", "/etc/passwd", "sub/../../secret", "secret\x00", "|ls", "~/secret"])
def test_only_files_of_the_project_are_read(path):
    out = run(f"a \\input{{{path}}} b", {"sub/x.tex": "x"})
    assert [i["kind"] for i in out["items"] if i["type"] == "mark"] == ["file"]


def test_included_files_and_loops():
    texts = {"one.tex": "ONE \\input{sub/two}", "sub/two.tex": "TWO \\input{../one} \\input{three}", "sub/three.tex": "THREE"}
    tex = run("\\input{one}", texts)["tex"]
    assert tex.count("THREE") >= 1 and len(tex) < 5000


BOMBS = {
    "doubling": "".join(f"\\def\\{chr(98 + i)}{{\\{chr(97 + i)}\\{chr(97 + i)}}}" for i in range(24)) + "\\def\\a{aaaaaaaaaa}\\y",
    "loop": "\\def\\x{\\x\\x}\\x",
    "arguments": "\\newcommand{\\x}[1]{\\x{#1#1}}\\x{aaaa}",
    "groups": "{" * 100_000,
    "scripts": "$" + "a^{" * 50_000 + "$",
    "environments": "\\begin{itemize}\\item " * 20_000,
    "options": "\\foo[" * 100_000,
    "conditions": "\\iftrue" * 20_000,
    "matrices": "$" + "\\left\\{\\begin{array}{l}" * 20_000 + "$",
    "table": "\\begin{tabular}{" + "l" * 1000 + "}" + "a & " * 100_000 + "\\end{tabular}",
    "columns": "\\begin{tabular}{*{99999}{*{99999}{l}}}a\\end{tabular}",
    "tags": "$$" + "\\tag{" * 50_000 + "$$",
    "dollars": "$" * 200_001,
    "spaces": "\\cite" + " " * 500_000 + "x \\item" + "\n" * 500_000,
    "names": "\\begin{thebibliography}{9}" + "\\bibitem{a}" + "A " * 200_000 + "\\end{thebibliography}\\cite{a}",
}


@pytest.mark.parametrize("name", BOMBS)
def test_hostile_input_ends_soon(name):
    """In the real process. The import also stops it after 20 s (pandoc.limited)."""
    source = "\\documentclass{article}\\begin{document}" + BOMBS[name] + "\\end{document}"
    done = subprocess.run([sys.executable, "-I", str(WORKER)], input=json.dumps({"main": "main.tex", "texts": {"main.tex": source}, "pictures": {}, "key": KEY, "unwrap": []}).encode(),
                          capture_output=True, timeout=60)
    assert done.returncode in (0, TOO_COMPLEX), done.stderr[-500:]
    assert len(done.stdout) < 60_000_000


def test_too_many_steps_is_an_error():
    with pytest.raises(TooComplex):
        run(BOMBS["loop"])


def test_only_cited_sources_with_clean_fields():
    bib = r"""
        @article{a, author={M{\"u}ller, K.}, title={The $\alpha$ of {B}}, year={in press}, abstract={long}, pages={1--9}}
        @article{A, title={twice}} @misc{unused, title={U}} @book{evil, title={x $#read("/etc/passwd")$ y}, year={2020}, publisher={{#panic()}}}"""
    text, known = bibliography(["a", "evil", "gone"], {}, [bib], [])
    assert known == {"a", "evil"}
    assert "unused" not in text and "abstract" not in text and "$" not in text and "in press" in text


def test_sources_from_a_finished_list():
    text, known = bibliography(["k"], {}, [], [r"\begin{thebibliography}{9}\bibitem[Knu84]{k} D.~E. Knuth and L. Lamport. \newblock {\em The TeXbook}. \newblock Addison, 1984.\end{thebibliography}"])
    assert known == {"k"}
    assert "author = {Knuth, D. E. and Lamport, L.}" in text and "The TeXbook" in text and "publisher = {{Addison, 1984}}" in text and "year = {1984}" in text


def test_a_class_cannot_break_text_and_proofs():
    """Some classes define these with their own typesetting code; a skipped command is unwrapped, but never one of formulas."""
    style = r"\newcommand{\text}[1]{broken #1}\newcommand{\proof}[1]{broken}\newcommand{\mathrm}[1]{broken}\newcommand{\endproof}{\broken}"
    source = r"\documentclass{own}\begin{document}\proof{Sketch.} One \text{two}.\endproof $\text{if } \mathrm{x}$\end{document}"
    out = rewrite({"main": "main.tex", "texts": {"main.tex": source, "own.cls": style}, "pictures": {}, "key": KEY, "unwrap": ["text", "mathrm"]})
    assert "broken" not in out["tex"] and r"\textit{Sketch.} One two." in re.sub(" +", " ", out["tex"])
    assert formulas(out) == [r"\text{if } \mathrm{x}"]


def test_a_label_can_have_a_comma():
    out = run(r"\section{A}\label{x, y}\ref{x, y} \cref{x, y}")
    assert [i["labels"] for i in out["items"] if i["type"] == "ref"] == [["x, y"], ["x", "y"]]


def test_let_keeps_the_old_meaning():
    out = run(r"$\eta_\oldfrac{1}{2}$", head=r"\let\oldeta=\eta \def\eta{\ensuremath{\oldeta}} \let\oldfrac\frac")
    assert formulas(out) == [r"{\eta}_{\frac{1}{2}}"]
