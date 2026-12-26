# Verify map

| Id | Surface | State | Touches | How to reach it | Proves it works | Not driven because |
|---|---|---|---|---|---|---|
| `validate.smoke` | repo validator | current tree | `*`, .claude-plugin/, scripts/validate.py | python3 scripts/validate.py | exit 0 |  |
| `repo.validate-plugin` | scripts/validate-plugin.sh | a plugin that passes | scripts/validate-plugin.sh, scripts/check-marketplace.py, scripts/list-hook-commands.py, plugins/dev-flow/ | run it on dev-flow | exit 0 |  |
| `repo.bump-list` | scripts/bump-version.py | list | scripts/bump-version.py, .claude-plugin/ | bump-version.py list | same plugin names as marketplace.json |  |
| `repo.version-gate` | scripts/check-version-bumped.py | commits since origin/main | scripts/check-version-bumped.py, .claude-plugin/ | run with --base origin/main, as CI does; sees committed changes only | exit 0 |  |
| `berlin-flats.tests` | berlin-flats scripts | test suite | plugins/berlin-flats/ | bun install and bun test in a temporary copy | exit 0 |  |
| `job-search.ledger` | job-search ledger.sh | test suite | plugins/job-search/ | tests/ledger.test.sh | exit 0 |  |
| `job-search.status` | job-search status.sh | test suite | plugins/job-search/ | tests/status.test.sh | exit 0 |  |
| `job-search.eval` | job-search skills | eval suite, real model | plugins/job-search/ | claude plugin eval, one run, 2 USD cap | every case passes | paid: runs real model sessions |
| `bookclub.hook-passes` | bookclub hook | message inside the word limit | plugins/bookclub/ | PostToolUse command with a 150 word announcement | exit 0 |  |
| `bookclub.hook-blocks` | bookclub hook | message too short | plugins/bookclub/ | PostToolUse command with a 3 word announcement | exit 2 and the reason |  |
| `bookclub.eval` | bookclub skills | eval suite, real model | plugins/bookclub/ | claude plugin eval, one run, 2 USD cap | every case passes | paid: runs real model sessions |
| `ideation.hook-passes` | ideation hook | valid stage file | plugins/ideation/ | PostToolUse command with a valid problem_space.md | exit 0 |  |
| `ideation.hook-blocks` | ideation hook | stage file without frontmatter | plugins/ideation/ | PostToolUse command with an invalid problem_space.md | exit 2 and the reason |  |
| `taskwarrior.start-empty` | taskwarrior SessionStart hook | no tasks | plugins/taskwarrior/ | temporary TASKRC and TASKDATA, run the hook | no output |  |
| `taskwarrior.start-lists` | taskwarrior SessionStart hook | one pending task | plugins/taskwarrior/ | add a task, run the hook | the task is listed |  |
| `taskwarrior.stop-allows` | taskwarrior Stop hook | no active task | plugins/taskwarrior/ | add a task, run the hook | no output |  |
| `taskwarrior.stop-blocks` | taskwarrior Stop hook | a task still active | plugins/taskwarrior/ | start a task, run the hook | a block decision naming the task |  |
| `prototyping.commit-hook` | prototyping hook | commit message check | plugins/prototyping/ | commit in a session with the plugin | a bad message is denied | prompt hook: a model judges it, so there is no script to run and no paid driver yet |
| `hooks.live-session` | bookclub, ideation, taskwarrior hooks | fired by a real session | plugins/bookclub/hooks/, plugins/ideation/hooks/, plugins/taskwarrior/hooks/ | use the tool in a session with the plugin | Claude Code calls the hook | needs a model session; the hook rows feed a stand-in event |
| `dev-flow.contract-js` | verify contract (JavaScript) | test suite | plugins/dev-flow/ | node --test | exit 0 |  |
| `dev-flow.contract-py` | verify contract (Python) | test suite | plugins/dev-flow/ | python3 -m unittest | exit 0 |  |
| `dev-workflow.loads` | dev-workflow plugin | validate and install | plugins/dev-workflow/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `dev-workflow.behaviour` | dev-workflow skills, commands and agents | used in a session | plugins/dev-workflow/ | ask for it in a session | the skill or command does its job | no eval suite |
| `job-search.loads` | job-search plugin | validate and install | plugins/job-search/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `smart-home.loads` | smart-home plugin | validate and install | plugins/smart-home/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `smart-home.behaviour` | smart-home skills, commands and agents | used in a session | plugins/smart-home/ | ask for it in a session | the skill or command does its job | no eval suite |
| `file-tools.loads` | file-tools plugin | validate and install | plugins/file-tools/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `file-tools.behaviour` | file-tools skills, commands and agents | used in a session | plugins/file-tools/ | ask for it in a session | the skill or command does its job | no eval suite |
| `scholarly-research.loads` | scholarly-research plugin | validate and install | plugins/scholarly-research/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `scholarly-research.behaviour` | scholarly-research skills, commands and agents | used in a session | plugins/scholarly-research/ | ask for it in a session | the skill or command does its job | no eval suite |
| `product.loads` | product plugin | validate and install | plugins/product/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `product.behaviour` | product skills, commands and agents | used in a session | plugins/product/ | ask for it in a session | the skill or command does its job | no eval suite |
| `bookclub.loads` | bookclub plugin | validate and install | plugins/bookclub/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `rapid-mvp.loads` | rapid-mvp plugin | validate and install | plugins/rapid-mvp/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `rapid-mvp.behaviour` | rapid-mvp skills, commands and agents | used in a session | plugins/rapid-mvp/ | ask for it in a session | the skill or command does its job | no eval suite |
| `berlin-events.loads` | berlin-events plugin | validate and install | plugins/berlin-events/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `berlin-events.behaviour` | berlin-events skills, commands and agents | used in a session | plugins/berlin-events/ | ask for it in a session | the skill or command does its job | no eval suite |
| `readitlater-digest.loads` | readitlater-digest plugin | validate and install | plugins/readitlater-digest/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `readitlater-digest.behaviour` | readitlater-digest skills, commands and agents | used in a session | plugins/readitlater-digest/ | ask for it in a session | the skill or command does its job | no eval suite |
| `prototyping.loads` | prototyping plugin | validate and install | plugins/prototyping/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `prototyping.behaviour` | prototyping skills, commands and agents | used in a session | plugins/prototyping/ | ask for it in a session | the skill or command does its job | no eval suite |
| `ideation.loads` | ideation plugin | validate and install | plugins/ideation/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `ideation.behaviour` | ideation skills, commands and agents | used in a session | plugins/ideation/ | ask for it in a session | the skill or command does its job | no eval suite |
| `vhs-berlin-agent.loads` | vhs-berlin-agent plugin | validate and install | plugins/vhs-berlin-agent/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `vhs-berlin-agent.behaviour` | vhs-berlin-agent skills, commands and agents | used in a session | plugins/vhs-berlin-agent/ | ask for it in a session | the skill or command does its job | no eval suite |
| `berlin-flats.loads` | berlin-flats plugin | validate and install | plugins/berlin-flats/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `berlin-flats.behaviour` | berlin-flats skills, commands and agents | used in a session | plugins/berlin-flats/ | ask for it in a session | the skill or command does its job | no eval suite |
| `bulletjournal.loads` | bulletjournal plugin | validate and install | plugins/bulletjournal/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `bulletjournal.behaviour` | bulletjournal skills, commands and agents | used in a session | plugins/bulletjournal/ | ask for it in a session | the skill or command does its job | no eval suite |
| `taskwarrior.loads` | taskwarrior plugin | validate and install | plugins/taskwarrior/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `taskwarrior.behaviour` | taskwarrior skills, commands and agents | used in a session | plugins/taskwarrior/ | ask for it in a session | the skill or command does its job | no eval suite |
| `finanz-pilot.loads` | finanz-pilot plugin | validate and install | plugins/finanz-pilot/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `finanz-pilot.behaviour` | finanz-pilot skills, commands and agents | used in a session | plugins/finanz-pilot/ | ask for it in a session | the skill or command does its job | no eval suite |
| `dev-flow.loads` | dev-flow plugin | validate and install | plugins/dev-flow/, .claude-plugin/ | claude plugin validate, marketplace add, install and list with an empty HOME | validate passes; installed and enabled with no load errors |  |
| `dev-flow.behaviour` | dev-flow skills, commands and agents | used in a session | plugins/dev-flow/ | ask for it in a session | the skill or command does its job | no eval suite |
