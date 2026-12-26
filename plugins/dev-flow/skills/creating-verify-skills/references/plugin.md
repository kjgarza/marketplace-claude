# Claude Code plugins and marketplaces

The user's entry points are the manifest the CLI loads, the scripts a skill runs and the events a hook receives.

- **Smoke row**: the repo's validator, or `claude plugin validate <path>`.
- **Script tests**: one row per plugin that has them.
- **Hooks**: run the script with fixture JSON on stdin, once with input that must pass and once with input that must be blocked. Point any state it writes at a temporary directory.
- **Evals** cost money, so their rows are `paid:`. Cap each run, for example `claude plugin eval <path> --runs 1 --ablation none --no-publish --max-cost-usd 2`.
- A plugin with nothing runnable gets a row with the reason, such as `no eval suite`.
- `Touches` is the plugin's folder.

```python
# .claude/skills/verify/verify.py
import json
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # keeps __pycache__ out of the skill folder
from contract import run_rows  # noqa: E402

SKILL = Path(__file__).resolve().parent
ROOT = SKILL.parents[2]


def command(row_id, argv, expect=0, stdin=None):
    def drive(out_dir):
        done = subprocess.run(argv, cwd=ROOT, input=stdin, capture_output=True, text=True, timeout=240)  # under the 5 min budget
        name = f"{row_id}.txt"
        Path(out_dir, name).write_text(f"$ {' '.join(argv)}\n{done.stdout}{done.stderr}\nexit {done.returncode}\n")
        if done.returncode != expect:
            raise AssertionError(f"exit {done.returncode}, expected {expect} (see {name})")
        return name

    return drive


# The guard only reads this text from stdin; nothing runs it.
BLOCKED = json.dumps({"tool_name": "Bash", "tool_input": {"command": "git push --force"}})
DRIVERS = {
    "validate.smoke": command("validate.smoke", ["python3", "scripts/validate.py"]),
    "guard.blocks": command("guard.blocks", ["bash", "plugins/x/hooks/guard.sh"], expect=2, stdin=BLOCKED),
}

sys.exit(run_rows(ROOT, SKILL, DRIVERS, sys.argv[1:]))
```

A skill's own behaviour is proven only by an eval or a real session. Without one, say so in its row.
