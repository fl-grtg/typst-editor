"""LaTeX imports with Pandoc and Typst. Skipped without Pandoc; CI installs it (REQUIRE_PANDOC).

Each test converts one file that covers many features, because starting the programs takes most of the time."""
import json
import re
import shutil
import subprocess

import pytest
from docx_samples import png
from fastapi import HTTPException
from pypdf import PdfReader

from backend import convert_tex, pandoc, render

try:
    pandoc.command()
except HTTPException:
    pytest.skip("needs Pandoc 3.15", allow_module_level=True)
if not shutil.which("typst"):
    pytest.skip("needs Typst", allow_module_level=True)


def run(tmp_path, body, head="", pictures=None, lang="en", document_class="article", **texts):
    """(the Typst text, the result). The document must compile, and Typst must not find anything labelled <pwned> in it."""
    source = f"\\documentclass{{{document_class}}}\n\\usepackage{{amsmath}}\n{head}\n\\begin{{document}}\n{body}\n\\end{{document}}"
    pictures = pictures or {}
    files = [(n, d) for n, d in pictures.items() if d]
    out = convert_tex.convert("main.tex", {"main.tex": source, **{n.replace("__", "."): t for n, t in texts.items()}}, {n: bool(d) for n, d in pictures.items()}, files, lang, "references.bib")
    for name, data in [("main.typ", out["text"].encode()), ("references.bib", out["bibliography"].encode()), *files]:
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_bytes(data)
    for args in (["compile", "--root", ".", "main.typ"], ["query", "--root", ".", "main.typ", "<pwned>"]):
        done = subprocess.run(["typst", *args], cwd=tmp_path, capture_output=True, text=True, encoding="utf-8", timeout=30, preexec_fn=render._subprocess_preexec())
        assert done.returncode == 0, done.stderr + out["text"]
    assert json.loads(done.stdout) == []
    return out["text"], out


def pdf_words(tmp_path) -> str:
    return re.sub(r"\s", "", "".join(page.extract_text() for page in PdfReader(tmp_path / "main.pdf").pages))


def test_a_paper(tmp_path):
    text, out = run(tmp_path, r"""
\title{Cups \& Teams}\author{Robin Sample \and Sam Demo}\date{2024}\maketitle
\begin{abstract}We count cups.\end{abstract}
\section{Start}\label{sec:start}
Teams drink \cite{a,b}. See \eqref{eq:one}, Theorem~\ref{thm:x}, Figure~\ref{fig:both} and \ref{sec:start}. \unknowncommand{Kept words.}
\begin{equation}\label{eq:one} p_w(i) = \begin{cases} 1 & x > 0 \\ 0 & \text{else} \end{cases} \end{equation}
\begin{theorem}[Big]\label{thm:x} All cups are full. \end{theorem}
\begin{figure}\begin{subfigure}{.5\textwidth}\includegraphics{a}\caption{Left}\label{fig:l}\end{subfigure}\begin{subfigure}{.5\textwidth}\includegraphics{img/b.png}\caption{Right}\end{subfigure}
\caption{Both}\label{fig:both}\end{figure}
\begin{table}\caption{Counts}\begin{tabular}{l|S[table-format=2.1]}\toprule Team & Cups \\ \midrule \multicolumn{2}{c}{All} \\ A & 3 \\ \bottomrule\end{tabular}\end{table}
\begin{itemize}\item one \begin{enumerate}\item two\end{enumerate}\end{itemize}
\begin{lstlisting}[language=Python]
print("$#x")  % kept
\end{lstlisting}
\bibliographystyle{plain}\bibliography{refs}
""", r"\newtheorem{theorem}{Theorem}\graphicspath{{img/}}", {"img/a.png": png(), "img/b.png": png()},
                    refs__bib="@article{a, author={A, B}, title={One}, year=2001}\n@book{b, title={Two}, year={2002}}\n@book{c, title={Never}}")
    assert out["marks"] == 0 and out["issues"] == {}, out["issues"]
    assert "#todo" not in text
    assert "p_w\\(i\\)" in text  # p_w(i) would put (i) into the index
    assert "(#ref(<eq:one>, supplement: none))" in text
    words = pdf_words(tmp_path)
    for word in ("Cups&Teams", "RobinSample", "SamDemo", "Wecountcups.", "Keptwords.", "Theorem1(Big).Allcupsarefull.", "Figure1:Both", "(a)Left", "Counts", 'print("$#x")%kept', "One", "Two"):
        assert word in words, (word, words)
    assert "Never" not in words


def test_a_german_thesis(tmp_path):
    text, out = run(tmp_path, r"""
\tableofcontents\listoffigures\printglossary[title=Abk"urzungen]
\include{kapitel}
\appendix\chapter{Werte} \enquote{Ende}
\printbibliography""", r"""\usepackage[ngerman]{babel}\usepackage[style=authoryear]{biblatex}\addbibresource{lit.bib}\newacronym{wp}{WP}{W\"armepumpe}""", document_class="scrreprt", lang="de",
                    kapitel__tex=r"""\chapter{Einleitung}\label{ch:a} Eine \gls{wp}, eine \gls{wp} \parencite[vgl.][34]{m}.
\begin{equation}\label{e} \dot Q = \SI{3}{\kilo\watt} \end{equation} \begin{figure}\begin{tikzpicture}\draw (0,0);\end{tikzpicture}\caption{Schema}\end{figure}
\begin{algorithm}\caption{Los}\begin{algorithmic}\While{$a > 0$}\State $a \gets a-1$\EndWhile\end{algorithmic}\end{algorithm}
\includegraphics{alt.eps}""", lit__bib="@book{m, author={Muster, Kim}, title={Speicher}, date={2020-13-40}}", pictures={"alt.eps": b""})
    assert out["issues"] == {"drawing": 1, "image_format": 1, "pseudo_code": 1} and out["marks"] == 2
    assert '#set text(lang: "de")' in text and 'style: "apa"' in text
    words = pdf_words(tmp_path)
    for word in ("Inhaltsverzeichnis", "Abbildungsverzeichnis", "Abkürzungen", "EineWärmepumpe(WP),eineWP", "(1.1)", "Zeichnungnichtumgewandelt", "Bildnichtumgewandelt:alt.eps", "Algorithmus1", "AWerte", "„Ende“", "Speicher"):
        assert word in words, (word, words)


LIVE = '#metadata("x")<pwned>'


def test_text_never_becomes_typst_code(tmp_path):
    """Every place where words of the author end up in the document."""
    maths = r"$" + LIVE + "$"
    tex = LIVE.replace("#", r"\#")
    text, out = run(tmp_path, rf"""
\title{{{tex} {LIVE}}}\author{{{LIVE}}}\maketitle
{LIVE} {tex} $x {LIVE}$ \texttt{{{LIVE}}} \verb|`{LIVE}`| */ // ]{tex}[ \evil \begin{{foo}}{LIVE}\end{{foo}} \foo{{{LIVE}}}
\section{{{tex}}}\label{{a>{LIVE}}} \ref{{a>{LIVE}}} \ref{{none>] {LIVE}}} \cite{{none] {LIVE}}} \cite{{k}}
\begin{{lstlisting}}
```
{LIVE}
\end{{lstlisting}}
\begin{{verbatim}}
````` {LIVE}
\end{{verbatim}}
\includegraphics{{a") {LIVE}.png}} \includegraphics[width={LIVE}]{{gone{LIVE}.eps}} \input{{{LIVE}}}
\begin{{equation}}\label{{e") {LIVE}}} \text{{" {LIVE}}} \operatorname{{" {LIVE}}} \tag{{" {LIVE}}} \end{{equation}}
\begin{{figure}}\caption{{{LIVE}}}\label{{f) {LIVE}}}\end{{figure}}
\begin{{tabular}}{{l}}{LIVE} & ] {tex}\end{{tabular}}
\begin{{theorem}}[{LIVE}]{LIVE}\end{{theorem}} \href{{https://a.example/") {LIVE}}}{{{LIVE}}} \url{{") {LIVE}}}
\begin{{algorithmic}}\State {LIVE}\end{{algorithmic}}
\begin{{tikzpicture}}{LIVE}\end{{tikzpicture}} \unknownmath $\unknownmath{{" {LIVE}}}$ \gls{{x}} \printglossary
\typst{{{LIVE}}} \begin{{typst}}{LIVE}\end{{typst}} \special{{typst:{LIVE}}} \write18{{id}}
\begin{{thebibliography}}{{9}}\bibitem[{maths}]{{k}} {LIVE}. \newblock {maths} {LIVE} $]{LIVE}$.\end{{thebibliography}}
""", rf"\newcommand{{\evil}}{{{LIVE} $\text{{{LIVE}}}$}}\newacronym{{x}}{{{LIVE}}}{{{LIVE}}}\newtheorem{{theorem}}{{{LIVE}}}", {'a") #.png': b"", f"gone{LIVE}.eps": b""})
    assert "metadata" in text and "typst_error" not in out["issues"]


def test_bib_fields_never_become_typst_code(tmp_path):
    fields = ", ".join(f"{name}={{${LIVE}$ \\$ {LIVE} {{\\textit{{$}}}} {LIVE}}}" for name in ("author", "title", "publisher", "note", "journal", "howpublished", "abstract", "url", "doi"))
    text, out = run(tmp_path, r"\cite{a,b}\bibliography{r}", r__bib=f"@article{{a, {fields}, year=2000}}\n@misc{{b, {fields}, date={{{LIVE}}}}}\n@misc{{c] {LIVE}, title={{x}}}}")
    assert "$" not in out["bibliography"] and "typst_error" not in out["issues"]


def test_what_fails_is_marked_and_the_document_opens(tmp_path):
    text, out = run(tmp_path, r"""Before $\notacommand{x}$ middle \ref{gone} \cite{gone} \input{gone} \includegraphics{broken.png} after.
\[ \begin{array}{l} \unknown \end{array} \] End.""", pictures={"broken.png": b"\x89PNG\r\n\x1a\nbroken"})
    assert out["marks"] == text.count("todo[") == 6, (out, text)
    assert out["issues"] == {"formula": 2, "reference": 1, "citation": 1, "missing_file": 1, "image_format": 1}
    words = pdf_words(tmp_path)
    assert all(word in words for word in ("Before", "middle", "after.", "End.", r"\notacommand{x}"))


def test_limits(monkeypatch, tmp_path):
    with pytest.raises(HTTPException) as e:
        run(tmp_path, r"\def\x{\x\x}\x")
    assert e.value.detail["code"] == "too_complex"  # type: ignore[index]
    monkeypatch.setattr(convert_tex, "BUDGET_S", 0.5)
    with pytest.raises(HTTPException) as e:
        run(tmp_path, "x")
    assert e.value.detail["code"] == "conversion_timeout"  # type: ignore[index]


def test_a_huge_table(tmp_path):
    _, out = run(tmp_path, r"\begin{longtable}{lll}" + r"a & $x_1$ & c \\" * 3000 + r"\end{longtable}")
    assert out["issues"] == {}


def test_words_units_and_signs_stay(tmp_path):
    text, out = run(tmp_path, r"""
Das ist \wichtig{nicht} erlaubt. \unknownnum{42} \unknownspace{3cm} \cmark \ding{55} \textpm \ch{H2O} \foo
\SI{0.24}{\watt\per\square\metre\per\kelvin} \si{\per\second} \SI{3}{\year} $\SI{2}{\metre}$ \nicefrac{1}{2}
$x \verb|y"z|$ $\text{a \lstinline{b"c} d}$ $\begin{vmatrix}a&b\\c&d\end{vmatrix}$
\begin{tabular}{>{$}c<{$}r<{\,\%}@{\,kg}>{\raggedright}p{2cm}@{\hskip 3pt}l}x^2&5&w&v\\\midrule \multicolumn{2}{c}{All}&&\end{tabular}
\begin{tblr}{colspec={ll},hlines}one&two\end{tblr}
\begin{algorithm}\For{$i=1$ \KwTo $n$}{\If{$a$ \And $b$}{go\;}}\end{algorithm}
""", r"\usepackage{siunitx}\DeclareSIUnit{\year}{a}\newcommand{\wichtig}[1]{{\bfseries#1}}\newcommand{\cmark}{\ding{51}}")
    assert "Das ist *nicht* erlaubt. 42" in text and "✓" in text and "✗" in text and "±" in text
    assert 'upright("m")^(- 2) thin upright("K")^(- 1)' in text and 'upright("s")^(- 1)' in text and "3~a" in text
    assert re.search(r"\[\$x\^2\$\], \[5\s%\skg\], \[w\], \[v\]", text) and "[one], [two]" in text and "columns: 2" in text
    assert "*to* $n$" in text and "*and* $b$" in text
    assert out["marks"] == 0 and out["issues"]["command"] == 1  # only \foo


def test_numbers_are_those_of_latex(tmp_path):
    text, _ = run(tmp_path, r"""
\chapter{One}\begin{equation}\label{e}x\end{equation}\begin{equation}\tag{X}\label{t}y\end{equation}
\begin{align}a\\b\nonumber\\c\end{align}\begin{equation}\label{four}z\end{equation}
\begin{subequations}\label{sub}\begin{equation}p\end{equation}\begin{equation}\label{b}q\end{equation}\end{subequations}
\begin{equation}\label{six}z\end{equation}
See \eqref{e}; (\ref{t}); $\eqref{four}$; \eqref{sub}; \eqref{b}; \eqref{six}. \cites(see)[1]{one}{two}
\bibliography{refs}\appendix\chapter{Last}Words after the sources.
""", document_class="report", refs__bib="@book{one,title={Aa},author={A, X},year=2001}\n@book{two,title={Bb},author={B, X},year=2002}")
    words = pdf_words(tmp_path)
    assert "See(1.1);(X);(1.4);(1.5a);(1.5b);(1.6)." in words, text
    assert "see@one[1]@two" in text.replace(" ", "") and text.index("#bibliography(") < text.index("= Last")
