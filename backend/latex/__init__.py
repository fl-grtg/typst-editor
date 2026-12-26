"""The text part of the LaTeX import: macros, environments and sources, rewritten before Pandoc reads the document.

Everything here handles hostile text and runs only in the child process that backend/convert_tex.py starts and limits
(project.py). It works on strings alone: no file is opened, nothing is executed."""
