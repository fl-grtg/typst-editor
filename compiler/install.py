#!/usr/bin/env python3
"""Install a wasm-bindgen output folder as the vendored Typst compiler.

The JavaScript side stays the published all-in-one bundle. Its glue finds everything
in the WASM by stable names except two closure helpers, which wasm-bindgen numbers
anew for every build. Those two exports get the numbers the bundle asks for.
"""
from __future__ import annotations

import hashlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENDOR = ROOT / "vendor"
STEM = "typst-compiler-0.8.0-rc3-map"
# How each helper is used in the generated glue -> its name in the bundle.
HELPERS = {
    r"makeMutClosure\(arg0, arg1, (?:wasm\.)?(__wasm_bindgen_func_elem_\d+)\)": "__wasm_bindgen_func_elem_39816",
    r"return (?:wasm\.)?(__wasm_bindgen_func_elem_\d+)\(a, state0\.b, arg0, arg1\)": "__wasm_bindgen_func_elem_39808",
}


def rename(wasm: bytes, glue: str, bundle: str) -> bytes:
    marks = []
    for i, (pattern, name) in enumerate(HELPERS.items()):
        hit = re.search(pattern, glue)
        if not hit or name not in bundle:
            raise SystemExit(f"glue changed, cannot place {name}")
        old, mark = hit[1].encode(), (b"\0swap%d" % i).ljust(len(name), b"\1")
        if len(old) != len(name) or wasm.count(old) != 1:  # another length would shift the section
            raise SystemExit(f"cannot rename {hit[1]} to {name}")
        wasm = wasm.replace(old, mark)
        marks.append((mark, name.encode()))
    for mark, new in marks:  # second pass: a new name may equal the other helper's old one
        wasm = wasm.replace(mark, new)
    return wasm


def main() -> None:
    pkg = Path(sys.argv[1])
    glue = (pkg / "typst_ts_web_compiler.js").read_text("utf-8")
    bundle = next(VENDOR.glob("typst-all-in-one-*.js")).read_text("utf-8")
    data = rename((pkg / "typst_ts_web_compiler_bg.wasm").read_bytes(), glue, bundle)
    name = f"{STEM}-{hashlib.sha256(data).hexdigest()[:12]}.wasm"
    (VENDOR / name).write_bytes(data)
    for old in VENDOR.glob("typst-compiler-*.wasm"):
        if old.name == name:
            continue
        for path in (ROOT / "web/js/50-preview.js", VENDOR / "manifest.json"):
            path.write_bytes(path.read_bytes().replace(old.name.encode(), name.encode()))
        old.unlink()
    print(f"vendor/{name} ({len(data) / 1048576:.1f} MiB)")


if __name__ == "__main__":
    main()
