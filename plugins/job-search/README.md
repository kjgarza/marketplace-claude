# job-search

Finds matching roles, prepares application materials, and identifies LinkedIn contacts at target companies.

## Installation

```
/plugin install job-search@marketplace-claude
```

## Skills

- `job-search` - Find, score and prepare applications for roles against a locally configured candidate profile (`load-context.sh --init` to set up)
- `find-jobs` - Search job boards, match roles to a candidate profile, draft cover letters
- `find-linkedin-contacts` - Find hiring managers and team members to reach out to (consumes `find-jobs` output)

## Requirements

`job-search` scripts need `bash`, `curl`, `jq`, `grep`, `sed` and `perl` (Ashby HTML to text). Optional: `JINA_API_KEY` for the Jina Reader fallback, used when a posting isn't on a supported ATS API.

In your target-companies file, the **Board** column (`<ats>:<slug>`, e.g. `greenhouse:anthropic`) is optional. If a file has no Board column, or a company's Board is `-`, nothing is swept for it and the skill uses the career page instead.

## Pipeline ledger

`job-search` remembers jobs between runs in `<leads_dir>/pipeline.json` (the `leads_dir` from your config). Full Search and Company Search drop URLs already in it, then record every role they score; Deep Analysis records its result, Application Package marks the job `prepared`, and telling the skill you applied or declined records `submitted` or `passed`. A new user needs no setup: the first run creates the file.

Only `skills/job-search/scripts/ledger.sh` writes the ledger (bash and `jq`). It is keyed by job URL, keeps fields and entries it doesn't know about, and never moves a status backwards (`discovered`, `scored`, `preparing`, `prepared`, `notified`, `approved`, `submitted`, `interviewing`, `offer`, then `rejected`, `passed`, `expired`). The exception: a `passed` or `expired` job can be reopened by a deliberate move to `preparing` or later, so a job you skipped and then applied to is recorded; an automatic rescore never reopens it. Each write goes through a temp file and leaves the previous version in `pipeline.json.bak`. A malformed ledger is refused with an error and left untouched. Unattended runs (`run-job-search.sh`) are allowed to call the script.

```bash
bash skills/job-search/scripts/ledger.sh <leads_dir>/pipeline.json list
```

Tests: `bash tests/ledger.test.sh` (from this plugin's directory).

## License

MIT License
