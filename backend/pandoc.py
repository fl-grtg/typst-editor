"""Runs the Pandoc program on hostile files: fixed arguments, own process group, limits on time, memory and output."""
from __future__ import annotations

import logging
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from fastapi import HTTPException

log = logging.getLogger("typst.pandoc")

VERSION = (3, 15)  # the version the Dockerfile ships; older ones read fewer files and write other Typst
TIMEOUT_S = 20.0
HEAP = "512M"
NURSERY = "64M"  # more memory before each garbage collection: halves the time of long documents
MEM_BYTES = 1_000_000_000
CPU_S = 30
FSIZE_BYTES = 100 * 1024 * 1024
HEAP_EXHAUSTED = 251  # exit code of the Haskell runtime when -M is reached
FILTER_ERRORS = (83, 84)  # our own filter failed: a bug here, not in the file
ENV_ALLOW = ("PATH", "TZ", "SYSTEMROOT", "WINDIR")


def problem(status: int, code: str, message: str) -> HTTPException:
    """An error the interface can tell apart by its code."""
    return HTTPException(status, {"code": code, "message": message})


_versions: dict[tuple[str, int], tuple[tuple[int, ...], float]] = {}  # version and when to ask again
RETRY_S = 60.0  # after a failed check, for example on a computer that was busy while the server started


def _version(exe: str, mtime: int) -> tuple[int, ...]:
    version, until = _versions.get((exe, mtime), ((), 0.0))
    if time.monotonic() >= until:
        version = _ask_version(exe)
        _versions[exe, mtime] = (version, float("inf") if version else time.monotonic() + RETRY_S)
    return version


def _ask_version(exe: str) -> tuple[int, ...]:
    try:
        out = subprocess.run([exe, "--version"], capture_output=True, timeout=10, stdin=subprocess.DEVNULL).stdout
        return tuple(int(n) for n in out.split()[1].split(b"."))
    except (OSError, subprocess.SubprocessError, ValueError, IndexError) as e:
        log.warning("pandoc --version failed: %s", e)
        return ()


def command() -> list[str]:
    """The program to run. 501 with a clear message when this installation has no usable Pandoc."""
    exe = shutil.which("pandoc")
    if not exe or _version(exe, os.stat(exe).st_mtime_ns) < VERSION:
        raise problem(501, "pandoc_missing", "This server needs Pandoc %d.%d or newer for that" % VERSION)
    return [exe]


def available() -> bool:
    """The interface offers the import only then. The compiler worker runs from the same image as the app."""
    try:
        return bool(command())
    except HTTPException:
        return False


def _limits() -> None:
    import resource
    res: Any = resource
    # Not RLIMIT_AS: the Haskell runtime reserves far more address space than it uses. RLIMIT_DATA counts
    # only the memory it can write to. The heap itself is limited by -M.
    for what, value in ((res.RLIMIT_DATA, MEM_BYTES), (res.RLIMIT_CPU, CPU_S), (res.RLIMIT_FSIZE, FSIZE_BYTES), (res.RLIMIT_CORE, 0)):
        try:
            res.setrlimit(what, (value, value))
        except (ValueError, OSError) as e:
            log.warning("pandoc limit %s failed: %s", what, e)


def _kill_tree(proc: subprocess.Popen) -> None:
    if sys.platform == "win32":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True)
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)  # its own session, so the group holds every child
        except ProcessLookupError:
            pass
    proc.kill()
    proc.wait()


def limited(cmd: list[str], cwd: Path, timeout: float, given: Path | None = None, output: Path | None = None) -> int:
    """Run a program for a hostile file with all limits: its exit code, below zero when a signal stopped it. The first
    lines of its messages are in stderr.txt."""
    # HOME is the working folder: no user data directory with templates or defaults files.
    env = {k: os.environ[k] for k in ENV_ALLOW if os.environ.get(k)}
    env |= dict.fromkeys(("HOME", "XDG_DATA_HOME", "APPDATA", "USERPROFILE", "TMPDIR", "TEMP", "TMP"), str(cwd))
    env["LANG"] = "C.UTF-8"
    with open(cwd / "stderr.txt", "wb") as err, open(given or os.devnull, "rb") as stdin, open(output or os.devnull, "wb") as stdout:
        posix: dict[str, Any] = {} if sys.platform == "win32" else {"start_new_session": True, "preexec_fn": _limits}
        proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=stdin, stdout=stdout, stderr=err, **posix)
        try:
            return proc.wait(timeout)
        except subprocess.TimeoutExpired as e:
            raise problem(422, "conversion_timeout", "The file takes too long to convert") from e
        finally:
            if proc.poll() is None:
                _kill_tree(proc)


def run(args: list[str], cwd: Path, timeout: float | None = None) -> None:
    """Pandoc with our fixed `args` in the folder `cwd`, which holds everything it may read. Never pass text from
    a request or a document in `args`."""
    code = limited([*command(), "+RTS", f"-M{HEAP}", f"-A{NURSERY}", "-RTS", "--sandbox", *args], cwd, timeout if timeout is not None else TIMEOUT_S)
    if code == 0:
        return
    with open(cwd / "stderr.txt", "rb") as f:
        detail = f.read(2000).decode("utf-8", "replace")
    log.log(logging.WARNING if code in FILTER_ERRORS else logging.INFO, "pandoc exit %d: %s", code, detail)
    if code == HEAP_EXHAUSTED or code < 0:  # below zero: stopped by a signal, here one of the limits
        raise problem(422, "too_complex", "The file needs too much memory or time to convert")
    raise problem(422, "conversion_failed", "The file could not be read")
