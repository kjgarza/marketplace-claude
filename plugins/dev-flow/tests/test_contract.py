import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parent / "skills" / "creating-verify-skills" / "assets"
sys.path.insert(0, str(ASSETS))

from contract import CouldNotRun, changed_files, parse_args, parse_states, run_rows, select_rows  # noqa: E402

STATES = (HERE / "fixtures" / "states.md").read_text()
EXPECTED = (HERE / "fixtures" / "expected-full.md").read_text()
ROWS = parse_states(STATES)
DRIVERS = {"home.smoke": lambda out: "home a | b\nsecond line", "cart.empty": lambda out: "cart.png"}


def git(root, *args):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", *args],
        cwd=root, check=True, capture_output=True,
    )


def write(root, name, body="one\ntwo\nthree\n"):
    path = Path(root) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(body)


def ids(rows):
    return [r["id"] for r in rows]


def pick(mode, changed):
    return select_rows(ROWS, mode=mode, changed=changed, watch=["src/"], only=None, paid=False)


def boom(out):
    raise AssertionError("no empty message\nstack")


class ContractTest(unittest.TestCase):
    def repo(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        write(root, ".claude/skills/verify/states.md", STATES)
        write(root, ".claude/skills/verify/watch-paths", "# app\nsrc/\n")
        write(root, ".gitignore", ".verify/\n")
        write(root, "src/cart/a.ts")
        git(root, "init", "-q")
        git(root, "add", "-A")
        git(root, "commit", "-qm", "init")
        return root

    def run_in(self, root, args=(), drivers=DRIVERS, **opts):
        code = run_rows(root, root / ".claude/skills/verify", drivers, list(args), log=lambda s: None, **opts)
        found = list(root.glob(".verify/*/report.md"))
        return code, (found[0].read_text() if found else None)

    def test_parses_rows_and_splits_touches(self):
        self.assertEqual(ids(ROWS), ["home.smoke", "cart.empty", "pay.live", "old.row"])
        self.assertEqual(ROWS[1]["touches"], ["src/cart/", "src/shared/"])
        self.assertEqual(ROWS[0]["touches"], ["*"])

    def test_escaped_pipe_stays_inside_a_cell(self):
        self.assertEqual(ROWS[0]["proves"], "heading a | b visible")

    def test_a_table_with_a_missing_column_cannot_run(self):
        for bad in ("| Id | State |\n|---|---|\n", STATES + "| x | y |\n"):
            with self.assertRaises(CouldNotRun):
                parse_states(bad)

    def test_parses_flags_and_rejects_unknown_ones(self):
        self.assertEqual(parse_args([]), {"mode": "full", "slug": "run", "only": None, "paid": False, "doctor": False})
        self.assertEqual(parse_args(["--quick", "--slug", "x"])["mode"], "quick")
        for bad in (["--quik"], ["--slug", "../x"], ["--only"]):
            with self.assertRaises(CouldNotRun):
                parse_args(bad)

    def test_quick_runs_matching_rows_plus_smoke(self):
        self.assertEqual(ids(pick("quick", ["src/cart/a b.ts"])["run"]), ["home.smoke", "cart.empty"])

    def test_quick_sees_deleted_and_renamed_files(self):
        root = self.repo()
        write(root, "src/cart/gone.ts", "x\n")
        git(root, "add", "-A")
        git(root, "commit", "-qm", "more")
        (root / "lib").mkdir()
        git(root, "mv", "src/cart/a.ts", "lib/a.ts")
        (root / "src/cart/gone.ts").unlink()
        write(root, "src/new file.ts")
        self.assertEqual(sorted(changed_files(root)), ["lib/a.ts", "src/cart/a.ts", "src/cart/gone.ts", "src/new file.ts"])

    def test_quick_on_a_clean_tree_runs_smoke_only(self):
        code, report = self.run_in(self.repo(), ["--quick"])
        self.assertEqual(code, 0)
        self.assertTrue(report.startswith("mode: quick\n"))
        self.assertIn("| - | quick selection | no changed files |", report)
        self.assertIn("| cart.empty | empty | not touched by this change |", report)
        self.assertNotIn("cart.png", report)

    def test_changed_watched_file_with_no_row_is_reported(self):
        root = self.repo()
        write(root, "src/new.ts")
        code, report = self.run_in(root, ["--quick"])
        self.assertEqual(code, 0)
        self.assertIn("| - | changed file | no row covers `src/new.ts` |", report)

    def test_full_run_matches_the_shared_report(self):
        code, report = self.run_in(self.repo())
        self.assertEqual(code, 1)
        self.assertEqual(report, EXPECTED)

    def test_a_skipped_paid_row_does_not_fail_a_full_run(self):
        code, _ = self.run_in(self.repo(), drivers={**DRIVERS, "old.row": lambda out: "old.png"})
        self.assertEqual(code, 0)

    def test_paid_runs_the_paid_row(self):
        _, report = self.run_in(self.repo(), ["--paid"], drivers={**DRIVERS, "pay.live": lambda out: "receipt"})
        self.assertIn("| pay.live | real charge | receipt |", report)

    def test_untouched_row_with_no_driver_is_listed_but_does_not_fail_quick(self):
        code, report = self.run_in(self.repo(), ["--quick"])
        self.assertEqual(code, 0)
        self.assertIn("| old.row | legacy | no driver |", report)

    def test_only_writes_mode_partial(self):
        code, report = self.run_in(self.repo(), ["--only", "cart"])
        self.assertEqual(code, 0)
        self.assertTrue(report.startswith("mode: partial\n"))
        self.assertIn("| home.smoke | first load | filtered out by --only cart |", report)

    def test_only_that_matches_nothing_cannot_run(self):
        self.assertEqual(self.run_in(self.repo(), ["--only", "nothing"]), (2, None))

    def test_failing_row_exits_1_and_is_listed_as_failed(self):
        code, report = self.run_in(self.repo(), ["--only", "cart"], drivers={"cart.empty": boom})
        self.assertEqual(code, 1)
        self.assertIn("| cart.empty | empty | FAILED: no empty message |", report)

    def test_a_driver_with_no_evidence_fails_the_row(self):
        code, report = self.run_in(self.repo(), ["--only", "cart"], drivers={"cart.empty": lambda out: ""})
        self.assertEqual(code, 1)
        self.assertIn("FAILED: driver returned no evidence", report)

    def test_a_driver_for_an_unknown_row_cannot_run(self):
        self.assertEqual(self.run_in(self.repo(), drivers={**DRIVERS, "typo": lambda out: "x"})[0], 2)

    def test_setup_failure_exits_2_and_creates_no_run_folder(self):
        root = self.repo()

        def setup():
            raise CouldNotRun("port in use")

        self.assertEqual(self.run_in(root, setup=setup)[0], 2)
        self.assertFalse((root / ".verify").exists())

    def test_a_setup_that_crashes_is_could_not_run(self):
        def setup():
            raise OSError("server exited")

        self.assertEqual(self.run_in(self.repo(), setup=setup)[0], 2)

    def test_doctor_starts_stops_and_writes_nothing(self):
        root, calls = self.repo(), []

        def setup():
            calls.append("up")
            return lambda: calls.append("down")

        self.assertEqual(self.run_in(root, ["--doctor"], setup=setup)[0], 0)
        self.assertEqual(calls, ["up", "down"])
        self.assertFalse((root / ".verify").exists())

    def test_a_quick_run_keeps_the_full_report_of_the_same_day(self):
        root = self.repo()
        self.run_in(root)
        self.run_in(root, ["--quick"])
        modes = sorted(p.read_text().splitlines()[0] for p in root.glob(".verify/*/report.md"))
        self.assertEqual(modes, ["mode: full", "mode: quick"])

    def test_a_second_table_or_a_detached_row_cannot_run(self):
        for bad in (STATES + "\n" + STATES, STATES + "\n| a | b | c | d | e | f | g |\n"):
            with self.assertRaises(CouldNotRun):
                parse_states(bad)

    def test_setup_runs_once_and_its_teardown_runs(self):
        calls = []

        def setup():
            calls.append("up")
            return lambda: calls.append("down")

        self.run_in(self.repo(), setup=setup)
        self.assertEqual(calls, ["up", "down"])

    def test_report_is_written_only_after_the_last_row(self):
        root = self.repo()
        self.assertIsNotNone(self.run_in(root)[1])
        script = root / ".verify" / "interrupt.py"
        script.write_text(
            "import sys\n"
            f"sys.path.insert(0, {json.dumps(str(ASSETS))})\n"
            "from contract import run_rows\n"
            f"root = {json.dumps(str(root))}\n"
            "run_rows(root, root + '/.claude/skills/verify',\n"
            "         {'home.smoke': lambda o: 'ok', 'cart.empty': lambda o: sys.exit(7)}, [])\n"
        )
        done = subprocess.run([sys.executable, "-B", str(script)], capture_output=True)
        self.assertEqual(done.returncode, 7)
        self.assertEqual(list(root.glob(".verify/*/report.md")), [])

    def test_first_line_is_the_mode(self):
        self.assertEqual(self.run_in(self.repo())[1].splitlines()[0], "mode: full")


if __name__ == "__main__":
    unittest.main()
