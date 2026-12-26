"""Verify contract: states.md in, rows chosen, report.md out.

Copy this file into .claude/skills/verify/ unchanged. The driver beside it supplies only the
drive functions. contract.mjs is the same contract in JavaScript; change both together.

    sys.exit(run_rows(root, skill_dir, drivers, sys.argv[1:], setup=setup))

drivers: {"<row id>": fn(out_dir) -> "evidence"}   raise to fail the row
setup:   optional fn() -> teardown; runs once, only if at least one row will run.
         Raise CouldNotRun (a busy port, say) to exit 2 without creating a run folder.
Exit codes: 0 all driven rows passed, 1 a row failed, 2 could not run.
Standard library only; runs on Python 3.9.
"""
from __future__ import annotations

import datetime
import os
import re
import subprocess
from pathlib import Path

COLUMNS = ["Id", "Surface", "State", "Touches", "How to reach it", "Proves it works", "Not driven because"]


class CouldNotRun(Exception):
    pass


def parse_args(argv):
    out = {"mode": "full", "slug": None, "only": None, "paid": False, "doctor": False}
    args = iter(argv)
    for arg in args:
        if arg == "--quick":
            out["mode"] = "quick"
        elif arg == "--paid":
            out["paid"] = True
        elif arg == "--doctor":
            out["doctor"] = True
        elif arg in ("--slug", "--only"):
            value = next(args, None)
            if value is None or value.startswith("--"):
                raise CouldNotRun(f"{arg} needs a value")
            out[arg[2:]] = value
        else:
            raise CouldNotRun(f"unknown flag {arg}")
    # One folder per mode by default, so a quick or --only run keeps the day's full report.
    if out["slug"] is None:
        out["slug"] = "partial" if out["only"] else "quick" if out["mode"] == "quick" else "run"
    if not re.fullmatch(r"[A-Za-z0-9._-]+", out["slug"]):
        raise CouldNotRun('--slug may hold letters, digits, ".", "_" and "-" only')
    return out


def _cells(line):
    line = re.sub(r"(?<!\\)\|$", "", re.sub(r"^\|", "", line.strip()))
    return [c.replace("\\|", "|").strip() for c in re.split(r"(?<!\\)\|", line)]


def _bare(text):
    return re.sub(r"^`(.*)`$", r"\1", text)


def parse_states(markdown):
    lines = markdown.splitlines()
    head = next((i for i, l in enumerate(lines) if l.strip().startswith("|") and _cells(l) == COLUMNS), None)
    if head is None:
        raise CouldNotRun("states.md needs one table with the columns: " + ", ".join(COLUMNS))
    rows = []
    for i in range(head + 2, len(lines)):
        if not lines[i].strip().startswith("|"):
            break
        c = _cells(lines[i])
        if len(c) != len(COLUMNS):
            raise CouldNotRun(f"states.md line {i + 1} has {len(c)} cells, expected {len(COLUMNS)}")
        row_id, surface, state, touches, reach, proves, not_driven = c
        row = {
            "id": _bare(row_id), "surface": surface, "state": state,
            "touches": [_bare(t.strip()) for t in touches.split(",") if t.strip()],
            "reach": reach, "proves": proves, "not_driven": not_driven,
        }
        if not row["id"] or any(r["id"] == row["id"] for r in rows):
            raise CouldNotRun(f"states.md line {i + 1}: missing or repeated Id")
        rows.append(row)
    # A second table or a row after a blank line would be dropped without a word.
    if any(l.strip().startswith("|") for l in lines[head + 2 + len(rows):]):
        raise CouldNotRun("states.md must hold one unbroken table")
    return rows


def changed_files(root):
    """Staged, unstaged, deleted and untracked paths from the repo root, both sides of a rename."""
    try:
        out = subprocess.run(
            ["git", "status", "--porcelain=v1", "-z", "--untracked-files=all"],
            cwd=root, check=True, capture_output=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError) as error:
        raise CouldNotRun(f"git status failed: {error}") from error
    fields = iter(out.decode("utf-8", "surrogateescape").split("\0"))
    files = []
    for field in fields:
        if not field:
            continue
        files.append(field[3:])
        # A rename or copy record is followed by its original path as a field of its own.
        if "R" in field[:2] or "C" in field[:2]:
            files.append(next(fields))
    return list(dict.fromkeys(files))


def _touched(row, name):
    return any(t != "*" and name.startswith(t) for t in row["touches"])


def select_rows(rows, *, mode, changed, watch, only, paid):
    run, skipped = [], []
    for row in rows:
        reason = None
        if row["not_driven"] and not (paid and row["not_driven"].startswith("paid:")):
            reason = row["not_driven"]
        elif only and only not in row["id"]:
            reason = f"filtered out by --only {only}"
        elif mode == "quick" and "*" not in row["touches"] and not any(_touched(row, f) for f in changed):
            reason = "not touched by this change"
        if reason is None:
            run.append(row)
        else:
            skipped.append({"id": row["id"], "state": row["state"], "reason": reason})
    if mode == "quick" and not changed:
        skipped.append({"id": "-", "state": "quick selection", "reason": "no changed files"})
    for name in changed:
        if any(name.startswith(w) for w in watch) and not any(_touched(r, name) for r in rows):
            skipped.append({"id": "-", "state": "changed file", "reason": f"no row covers `{name}`"})
    return {"run": run, "skipped": skipped}


def _cell(value):
    return re.sub(r"\s*\r?\n\s*", " ", str(value).strip()).replace("|", "\\|")


def _table(third, items):
    body = [f"| {_cell(i)} | {_cell(s)} | {_cell(v)} |" for i, s, v in items]
    return [f"| Id | State | {third} |", "|---|---|---|", *(body or ["| None | | |"])]


def _read(path):
    try:
        return Path(path).read_text(encoding="utf-8")
    except OSError as error:
        raise CouldNotRun(f"cannot read {path}") from error


def _start(setup):
    """A server that does not start is "could not run", not a failed row."""
    try:
        return setup() if setup else None
    except CouldNotRun:
        raise
    except Exception as error:
        raise CouldNotRun(f"setup failed: {error}") from error


def run_rows(root, skill_dir, drivers, args, setup=None, log=print):
    root, skill_dir = Path(root), Path(skill_dir)
    teardown = None
    try:
        opts = parse_args(args)
        rows = parse_states(_read(skill_dir / "states.md"))
        if not any("*" in r["touches"] for r in rows):
            raise CouldNotRun("states.md has no smoke row (Touches `*`)")
        unknown = [i for i in drivers if not any(r["id"] == i for r in rows)]
        if unknown:
            raise CouldNotRun("drivers without a row in states.md: " + ", ".join(unknown))
        if opts["doctor"]:
            teardown = _start(setup)
            log("doctor: ok")
            return 0
        watch = [l.strip() for l in _read(skill_dir / "watch-paths").splitlines()]
        watch = [l for l in watch if l and not l.startswith("#")]
        selection = select_rows(
            rows, mode=opts["mode"], changed=changed_files(root), watch=watch,
            only=opts["only"], paid=opts["paid"],
        )
        if not selection["run"]:
            raise CouldNotRun("no row selected to run")

        if any(r["id"] in drivers for r in selection["run"]):
            teardown = _start(setup)

        mode = "partial" if opts["only"] else opts["mode"]
        out_dir = root / ".verify" / f"{datetime.date.today().isoformat()}-{opts['slug']}"
        report_file = out_dir / "report.md"
        out_dir.mkdir(parents=True, exist_ok=True)
        if report_file.exists():
            report_file.unlink()  # an interrupted run must not leave an earlier report

        reasons = {s["id"]: s["reason"] for s in selection["skipped"] if s["id"] != "-"}
        verified, not_verified, failed = [], [], False
        for row in rows:
            row_id, state = row["id"], row["state"]
            driver = drivers.get(row_id)
            if not driver and not row["not_driven"]:
                # Listed in every mode; only a row this run should have driven fails it.
                not_verified.append((row_id, state, "no driver"))
                failed = failed or row_id not in reasons
            elif row_id in reasons:
                not_verified.append((row_id, state, reasons[row_id]))
            elif not driver:
                not_verified.append((row_id, state, "no driver"))
                failed = True
            else:
                # Exception, not BaseException: sys.exit and Ctrl-C must end the run with no report.
                try:
                    evidence = driver(str(out_dir))
                    if evidence is None or not str(evidence).strip():
                        raise RuntimeError("driver returned no evidence")
                    verified.append((row_id, state, evidence))
                    log(f"ok   {row_id}")
                except CouldNotRun:
                    raise
                except Exception as error:
                    message = (str(error) or type(error).__name__).split("\n")[0]
                    not_verified.append((row_id, state, f"FAILED: {message}"))
                    failed = True
                    log(f"FAIL {row_id}  {message}")
        not_verified += [(s["id"], s["state"], s["reason"]) for s in selection["skipped"] if s["id"] == "-"]

        report = "\n".join([
            f"mode: {mode}", "",
            "### Verified", *_table("Evidence", verified), "",
            "### Not verified", *_table("Reason", not_verified), "",
        ])
        partial = out_dir / "report.md.tmp"
        partial.write_text(report, encoding="utf-8")
        os.replace(partial, report_file)
        log(f"\n{report}\nReport: {report_file.relative_to(root)}")
        return 1 if failed else 0
    except CouldNotRun as error:
        log(f"could not run: {error}")
        return 2
    finally:
        if teardown:
            teardown()
