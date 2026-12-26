"""Words that LaTeX writes by itself, in the language of the document."""
from __future__ import annotations

_NAMES = ("keywords", "proof", "figure", "algorithm", "figures", "tables", "acronyms")
_WORDS = {
    "en": ("Keywords", "", "Figure", "Algorithm", "List of Figures", "List of Tables", "Acronyms"),
    "de": ("Schlagwörter", "Beweis", "Abbildung", "Algorithmus", "Abbildungsverzeichnis", "Tabellenverzeichnis", "Abkürzungsverzeichnis"),
    "es": ("Palabras clave", "Demostración", "Figura", "Algoritmo", "Índice de figuras", "Índice de tablas", "Siglas"),
    "fr": ("Mots-clés", "Démonstration", "Figure", "Algorithme", "Table des figures", "Liste des tableaux", "Sigles"),
    "it": ("Parole chiave", "Dimostrazione", "Figura", "Algoritmo", "Elenco delle figure", "Elenco delle tabelle", "Acronimi"),
    "nl": ("Trefwoorden", "Bewijs", "Figuur", "Algoritme", "Lijst van figuren", "Lijst van tabellen", "Afkortingen"),
    "pl": ("Słowa kluczowe", "Dowód", "Rysunek", "Algorytm", "Spis rysunków", "Spis tabel", "Skróty"),
}


def words(language: str) -> dict[str, str]:
    return dict(zip(_NAMES, _WORDS.get(language, _WORDS["en"]), strict=True))
