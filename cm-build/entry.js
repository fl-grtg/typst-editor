// Rebuild: cd cm-build && npm ci && npm run build (writes ../vendor-cm.js).
// CI job "vendor-bundle" rebuilds and fails on diff or > 700KB.
// One bundle, one instance per package: no CDN, no duplication problem.
export { syntaxTree, indentService } from "@codemirror/language";
export { ViewPlugin } from "@codemirror/view";
export { completionStatus } from "@codemirror/autocomplete";
export { indentMore, indentLess, undo, redo, undoDepth, redoDepth, defaultKeymap, historyKeymap, history, toggleComment, moveLineUp, moveLineDown, copyLineUp, copyLineDown, deleteLine } from "@codemirror/commands";
export { Compartment, EditorState, StateField, StateEffect, RangeSet, Prec } from "@codemirror/state";
export { EditorView, hoverTooltip, keymap, Decoration, WidgetType, lineNumbers, gutterLineClass, GutterMarker, drawSelection, highlightSpecialChars } from "@codemirror/view";
export { autocompletion, startCompletion, acceptCompletion, currentCompletions, closeCompletion, moveCompletionSelection, closeBrackets, snippetCompletion, nextSnippetField, prevSnippetField } from "@codemirror/autocomplete";
export { typst_lezer, typstLezerLinter, typstLezerDiagnostics, typstBuiltinSignatures, typstGlobalCompletions, typstMathCompletions, typstParser } from "codemirror-lang-typst/lezer";
export { linter, lintGutter, setDiagnostics, forEachDiagnostic } from "@codemirror/lint"; // F1: compiler errors via lint (F20 column ranges); resolved from the transitive pin (codemirror/codemirror-lang-typst, lock 6.9.7) — no direct dep, so package-lock stays untouched
// Theme overrides: @codemirror/language + @lezer/highlight are pinned as direct
// deps (package.json + lock) so `npm ci` keeps a single copy. Allows a var-driven
// HighlightStyle in index.html that beats the vendored Typst defaults.
export { syntaxHighlighting, HighlightStyle, foldGutter, bracketMatching, indentUnit, defaultHighlightStyle, toggleFold, foldAll, unfoldAll } from "@codemirror/language";
export { tags } from "@lezer/highlight";
export { typstTags } from "codemirror-lang-typst/lezer";

export { json } from "@codemirror/lang-json";
export { xml } from "@codemirror/lang-xml";
export { yaml } from "@codemirror/lang-yaml";
export { StreamLanguage } from "@codemirror/language";
export { toml } from "@codemirror/legacy-modes/mode/toml";
export { parse as parseYaml, stringify as stringifyYaml } from "yaml";
export { parse as parseToml } from "smol-toml";
