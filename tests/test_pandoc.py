"""How Pandoc is started and stopped. A small Python script stands in for the program."""
import os
import re
import sys
import time

import pytest
from fastapi import HTTPException

from backend import deps, pandoc


@pytest.fixture()
def fake(monkeypatch, tmp_path):
    def install(code: str) -> None:
        script = tmp_path / "fake.py"
        script.write_text(code, encoding="utf-8")
        monkeypatch.setattr(pandoc, "command", lambda: [sys.executable, str(script)])
    return install


def failure(call) -> tuple[int, str]:
    with pytest.raises(HTTPException) as e:
        call()
    detail: dict = e.value.detail  # type: ignore[assignment]
    return e.value.status_code, detail["code"]


def test_fixed_limits_and_no_secrets_reach_the_program(fake, tmp_path, monkeypatch):
    monkeypatch.setenv("REGISTRATION_INVITE_TOKEN", "secret-token-0123456789")
    monkeypatch.setenv("GHCRTS", "-M9G")
    fake("import json,os,sys; json.dump([sys.argv[1:], dict(os.environ)], open('seen.json','w'))")
    pandoc.run(["-f", "docx"], tmp_path)
    seen = (tmp_path / "seen.json").read_text()
    assert '["+RTS", "-M512M", "-A64M", "-RTS", "--sandbox", "-f", "docx"]' in seen
    assert "secret-token" not in seen and "GHCRTS" not in seen


@pytest.mark.parametrize("exit_code,code", [(1, "conversion_failed"), (64, "conversion_failed"), (251, "too_complex")])
def test_failures_have_codes(fake, tmp_path, exit_code, code):
    fake(f"import sys; sys.stderr.write('x' * 100000); sys.exit({exit_code})")
    assert failure(lambda: pandoc.run([], tmp_path)) == (422, code)


def _alive(pid: int) -> bool:
    if sys.platform == "win32":
        import subprocess
        return str(pid).encode() in subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True).stdout
    try:
        with open(f"/proc/{pid}/stat") as f:
            return f.read().rsplit(")", 1)[1].split()[0] != "Z"  # a zombie waits for init, it does not run
    except FileNotFoundError:
        return False


def test_timeout_stops_the_program_and_its_children(fake, tmp_path):
    fake("import subprocess,sys,time\n"
         "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
         "open('child.tmp','w').write(str(p.pid)); import os; os.replace('child.tmp','child.txt')\n"
         "time.sleep(60)")
    started = time.monotonic()
    assert failure(lambda: pandoc.run([], tmp_path, timeout=3)) == (422, "conversion_timeout")
    assert time.monotonic() - started < 30
    child = int((tmp_path / "child.txt").read_text())
    deadline = time.monotonic() + 10
    while _alive(child) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not _alive(child)


def test_missing_or_old_program_is_a_clear_error(monkeypatch, tmp_path):
    monkeypatch.setattr(pandoc.shutil, "which", lambda name: None)
    assert failure(pandoc.command) == (501, "pandoc_missing")
    monkeypatch.setattr(pandoc.shutil, "which", lambda name: sys.executable)
    for version, ok in (((3, 9, 0, 2), False), ((), False), ((3, 15), True), ((3, 15, 1), True)):
        monkeypatch.setattr(pandoc, "_version", lambda exe, mtime, v=version: v)
        if ok:
            assert pandoc.command() == [sys.executable]
        else:
            assert failure(pandoc.command) == (501, "pandoc_missing")


def test_a_failed_version_check_is_repeated_later(monkeypatch):
    answers, now = [(), (3, 15)], [100.0]
    monkeypatch.setattr(pandoc, "_versions", {})
    monkeypatch.setattr(pandoc, "_ask_version", lambda exe: answers.pop(0))
    monkeypatch.setattr(pandoc.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(pandoc.shutil, "which", lambda name: sys.executable)
    assert failure(pandoc.command) == failure(pandoc.command) == (501, "pandoc_missing")  # not at every request
    now[0] += pandoc.RETRY_S
    assert pandoc.command() == [sys.executable]
    now[0] += 1e6
    assert pandoc.command() == [sys.executable] and answers == []


def test_image_and_ci_install_the_same_checked_release():
    wanted = "%d.%d" % pandoc.VERSION
    docker = (deps.ROOT / "Dockerfile").read_text(encoding="utf-8")
    ci = (deps.ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
    assert re.search(r"PANDOC_VERSION=(\S+)", docker)[1] == wanted  # type: ignore[index]
    amd64 = re.search(r'amd64\).*PANDOC_SHA256="([0-9a-f]{64})"', docker)
    assert amd64 and amd64[1] in ci and f"pandoc-{wanted}-linux-amd64.tar.gz" in ci
    assert f"Pandoc {wanted}" in (deps.ROOT / "NOTICE").read_text(encoding="utf-8")


@pytest.mark.skipif(os.name == "nt", reason="limits exist on POSIX only")
def test_limits_apply_to_the_program(fake, tmp_path):
    fake("import resource as r; open('out.txt','w').write(str([r.getrlimit(x)[0] for x in (r.RLIMIT_DATA, r.RLIMIT_CPU, r.RLIMIT_FSIZE)]))")
    pandoc.run([], tmp_path)
    assert (tmp_path / "out.txt").read_text() == str([pandoc.MEM_BYTES, pandoc.CPU_S, pandoc.FSIZE_BYTES])
