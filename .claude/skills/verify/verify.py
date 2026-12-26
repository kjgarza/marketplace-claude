"""Driver for the verify skill of this plugin marketplace. Rows live in states.md."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import uuid
from contextlib import contextmanager
from pathlib import Path

sys.dont_write_bytecode = True  # keeps __pycache__ out of the skill folder
from contract import parse_states, run_rows  # noqa: E402

SKILL = Path(__file__).resolve().parent
ROOT = SKILL.parents[2]
TIMEOUT = 240  # under the 5 minute budget of a full run
PAID_TIMEOUT = 1800  # an eval is several model sessions; the cost cap bounds it first


@contextmanager
def sandbox():
    """A temporary HOME and the only variables anything under test starts with."""
    with tempfile.TemporaryDirectory() as home:
        yield Path(home), {
            "PATH": os.environ["PATH"],
            "HOME": home,
            "TMPDIR": home,
            "PYTHONDONTWRITEBYTECODE": "1",
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        }


def need(tool):
    # Some hooks exit 0 in silence when their tool is missing, which would look like a pass.
    if not shutil.which(tool):
        raise AssertionError(f"{tool} is not installed")


class Log:
    """Commands and their output, saved as the row's evidence even when the row fails."""

    def __init__(self, row_id, out_dir):
        self.name = f"{row_id}.txt"
        self.path = Path(out_dir, self.name)
        self.path.write_text("")

    def run(self, argv, env, cwd=ROOT, stdin=None, expect=0, timeout=TIMEOUT):
        done = subprocess.run(argv, cwd=cwd, env=env, input=stdin, capture_output=True, text=True, timeout=timeout)
        with self.path.open("a") as out:
            fed = f"stdin: {stdin}\n" if stdin else ""
            out.write(f"$ {' '.join(argv)}\n{fed}{done.stdout}{done.stderr}exit {done.returncode}\n\n")
        if done.returncode != expect:
            raise AssertionError(f"exit {done.returncode}, expected {expect} (see {self.name})")
        return done

    def expect(self, condition, message):
        if not condition:
            raise AssertionError(f"{message} (see {self.name})")


def command(row_id, *argv):
    def drive(out_dir):
        with sandbox() as (_, env):
            Log(row_id, out_dir).run(list(argv), env)
        return f"{row_id}.txt"

    return drive


def marketplace():
    return json.loads((ROOT / ".claude-plugin" / "marketplace.json").read_text())


def bump_list(out_dir):
    with sandbox() as (_, env):
        log = Log("repo.bump-list", out_dir)
        listed = log.run([sys.executable, "scripts/bump-version.py", "list"], env).stdout.split()
        wanted = [p["name"] for p in marketplace()["plugins"]]
        log.expect(sorted(listed) == sorted(wanted), "listed plugins differ from marketplace.json")
    return f"{log.name}: {len(listed)} plugins"


def loads(plugin):
    """What a user does first: the claude CLI checks the plugin, adds the marketplace and installs it."""
    row_id = f"{plugin}.loads"

    def drive(out_dir):
        need("claude")
        plugin_id = f"{plugin}@{marketplace()['name']}"
        with sandbox() as (_, env):
            log = Log(row_id, out_dir)
            log.run(["claude", "plugin", "validate", f"plugins/{plugin}"], env)
            log.run(["claude", "plugin", "marketplace", "add", str(ROOT)], env)
            log.run(["claude", "plugin", "install", plugin_id], env)
            listed = json.loads(log.run(["claude", "plugin", "list", "--json"], env).stdout)
            ours = [p for p in listed if p["id"] == plugin_id]  # the list also holds built-in plugins
            log.expect(bool(ours) and ours[0].get("enabled") and not ours[0].get("errors"), "not installed cleanly")
        return f"{log.name}: validated and installed by the claude CLI into an empty HOME"

    return drive


def berlin_flats(out_dir):
    need("bun")
    with sandbox() as (home, env):
        # A copy, so node_modules never lands in the repo.
        copy = home / "berlin-flats"
        shutil.copytree(ROOT / "plugins" / "berlin-flats", copy, ignore=shutil.ignore_patterns("node_modules"))
        log = Log("berlin-flats.tests", out_dir)
        log.run(["bun", "install", "--frozen-lockfile"], env, cwd=copy)
        done = log.run(["bun", "test"], env, cwd=copy)
        summary = [l.strip() for l in done.stderr.splitlines() if l.strip().startswith("Ran ")]
    return f"{log.name}: {summary[-1] if summary else 'bun test passed'}"


def hook(log, env, plugin, event, payload, expect=0):
    """Run the command hooks.json registers for an event, as Claude Code would, with the event on stdin."""
    config = json.loads((ROOT / "plugins" / plugin / "hooks" / "hooks.json").read_text())
    [argv] = [h["command"] for m in config["hooks"][event] for h in m["hooks"]]
    env = {**env, "CLAUDE_PLUGIN_ROOT": str(ROOT / "plugins" / plugin)}
    return log.run(["bash", "-c", argv], env, stdin=json.dumps(payload), expect=expect)


def write_hook(row_id, plugin, filename, content, blocked):
    def drive(out_dir):
        need("bun")
        with sandbox() as (home, env):
            log = Log(row_id, out_dir)
            payload = {"tool_name": "Write", "tool_input": {"file_path": str(home / filename), "content": content}}
            done = hook(log, env, plugin, "PostToolUse", payload, expect=2 if blocked else 0)
            if blocked:
                log.expect(done.stderr.startswith(f"{plugin}: "), "blocked without its message")
        return f"{log.name}: {'blocked with exit 2' if blocked else 'allowed'}, stand-in: hook event JSON on stdin"

    return drive


def taskwarrior(row_id, event, tasks, start, check):
    def drive(out_dir):
        need("task")
        session = f"verify-{uuid.uuid4()}"
        with sandbox() as (home, env):
            (home / "taskrc").write_text(f"data.location={home / 'taskdata'}\nconfirmation=off\n")
            (home / "taskdata").mkdir()
            env.update(TASKRC=str(home / "taskrc"), TASKDATA=str(home / "taskdata"))
            log = Log(row_id, out_dir)
            for text in tasks:
                log.run(["task", "add", text], env)
            if start:
                log.run(["task", "1", "start"], env)
            try:
                done = hook(log, env, "taskwarrior", event, {"session_id": session, "hook_event_name": event})
            finally:
                Path(f"/tmp/tw-stop-nudge-{session}").unlink(missing_ok=True)  # the hook hardcodes /tmp
            check(log, done.stdout)
        return f"{log.name}: stand-in: hook event JSON on stdin, temporary task database"

    return drive


def silent(log, out):
    log.expect(out.strip() == "", "expected no output")


def lists_task(log, out):
    log.expect("top pending" in out and "Buy synthetic milk" in out, "pending task not listed")


def blocks(log, out):
    decision = json.loads(out or "{}")
    log.expect(decision.get("decision") == "block" and "Buy synthetic milk" in decision.get("reason", ""), "did not block the stop")


def paid_eval(row_id, plugin):
    def drive(out_dir):
        need("claude")
        # The one kind of row that needs a login, so it names the real HOME and key itself.
        env = {k: os.environ[k] for k in ("PATH", "HOME", "ANTHROPIC_API_KEY") if k in os.environ}
        argv = ["claude", "plugin", "eval", f"plugins/{plugin}", "--runs", "1", "--ablation", "none",
                "--no-publish", "--max-cost-usd", "2", "--trust-plugin", "--output-dir", str(Path(out_dir, row_id))]
        Log(row_id, out_dir).run(argv, env, timeout=PAID_TIMEOUT)
        return f"{row_id}.txt and {row_id}/"

    return drive


WORDS = " ".join(["word"] * 150)  # inside the announcement limit of 120 to 220 words
STAGE = "---\nrun_id: verify-1\n---\nA synthetic problem statement, long enough to count as a body.\n"

DRIVERS = {
    "validate.smoke": command("validate.smoke", sys.executable, "scripts/validate.py"),
    "repo.validate-plugin": command("repo.validate-plugin", "bash", "scripts/validate-plugin.sh", "dev-flow"),
    "repo.bump-list": bump_list,
    "repo.version-gate": command("repo.version-gate", sys.executable, "scripts/check-version-bumped.py", "--base", "origin/main"),
    "berlin-flats.tests": berlin_flats,
    "job-search.ledger": command("job-search.ledger", "bash", "plugins/job-search/tests/ledger.test.sh"),
    "job-search.status": command("job-search.status", "bash", "plugins/job-search/tests/status.test.sh"),
    "job-search.eval": paid_eval("job-search.eval", "job-search"),
    "bookclub.eval": paid_eval("bookclub.eval", "bookclub"),
    "dev-flow.contract-js": command("dev-flow.contract-js", "node", "--test", "plugins/dev-flow/tests/contract.test.mjs"),
    "dev-flow.contract-py": command("dev-flow.contract-py", sys.executable, "-m", "unittest", "plugins/dev-flow/tests/test_contract.py"),
    "bookclub.hook-passes": write_hook("bookclub.hook-passes", "bookclub", "announce.md", WORDS, blocked=False),
    "bookclub.hook-blocks": write_hook("bookclub.hook-blocks", "bookclub", "announce.md", "Far too short.", blocked=True),
    "ideation.hook-passes": write_hook("ideation.hook-passes", "ideation", "problem_space.md", STAGE, blocked=False),
    "ideation.hook-blocks": write_hook("ideation.hook-blocks", "ideation", "problem_space.md", "No frontmatter.", blocked=True),
    "taskwarrior.start-empty": taskwarrior("taskwarrior.start-empty", "SessionStart", [], False, silent),
    "taskwarrior.start-lists": taskwarrior("taskwarrior.start-lists", "SessionStart", ["Buy synthetic milk"], False, lists_task),
    "taskwarrior.stop-allows": taskwarrior("taskwarrior.stop-allows", "Stop", ["Buy synthetic milk"], False, silent),
    "taskwarrior.stop-blocks": taskwarrior("taskwarrior.stop-blocks", "Stop", ["Buy synthetic milk"], True, blocks),
}

# From the map, not marketplace.json: a broken manifest must fail rows, not stop the driver from starting.
for row in parse_states((SKILL / "states.md").read_text()):
    if row["id"].endswith(".loads"):
        DRIVERS[row["id"]] = loads(row["id"].removesuffix(".loads"))

sys.exit(run_rows(ROOT, SKILL, DRIVERS, sys.argv[1:]))
