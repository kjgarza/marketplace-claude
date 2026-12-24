# job-search: PR/FAQ

Status: draft, 2026-12-22. A working-backwards document. The press release describes the plugin
as it is **intended** to be; it is not a claim about today. The internal FAQ says what works now.

---

## Press release

### job-search gives you a short list of jobs worth applying for, and everything you need to reach the person hiring

**A job search has two slow parts: finding the few roles that fit, and getting a human to read
your application.** Job boards help with neither. They return hundreds of results, many closed or
unsuitable, and leave you with an anonymous form. job-search does the reading for you and hands
back a handful of roles, each with a reason to apply and a way in.

You describe yourself once, in a profile kept on your own computer. When you ask for jobs, the
plugin sweeps company boards and the web, drops roles that are closed, stale, in the wrong place
or already seen, and scores the rest against your profile. You get a short ranked list. Every
entry has a live link, a score with its reasons, and an honest note on gaps.

For each role you pick, it prepares a lead pack: a cover letter written for that role, draft
answers to the questions on the real application form, and two or three people to contact (the
likely hiring manager, a peer, a recruiter) with a short message drafted for each.

You check it, change what you like, and send it yourself. The plugin never applies, connects or
messages for you. Then it remembers: what you sent, to whom, and when a follow-up is due.

---

## Customer FAQ

**Who is this for?**
An experienced professional running a selective search: a few good applications a week, not
hundreds. It suits someone already using Claude Code.

**How do I use it?**

| Step | You | The plugin | Your time (target) |
|---|---|---|---|
| Set up, once | Fill in your profile and target companies | Creates the template files | 30–60 min |
| Search, weekly | Ask "find jobs for me" | Returns up to 10 scored, open roles | 10 min to review |
| Choose | Pick the roles you want, and say why not for the rest | Saves the decision | included above |
| Prepare | Ask "prepare an application for this job" | Builds the lead pack | 15 min to edit each |
| Reach out | Send the application and messages | Records what you say you sent | 5 min each |
| Follow up | Ask "what needs a follow-up?" | Lists quiet leads with a drafted nudge | 5 min a week |

**What makes a lead "curated"?**
It passes all five checks: confirmed open, posted recently, compatible with where you can work,
not shown to you before, and above your score threshold. A search that finds two such roles
returns two. It does not pad the list.

**What is in a lead pack?**
The posting and apply link, the score and gaps, a cover letter, answers to the form's questions,
résumé talking points, named contacts with the source of each, and a message per contact. Anything
it could not confirm is marked, not guessed.

**Will it apply or send messages for me?**
No. A wrong message to a hiring manager cannot be recalled, so sending stays with you.

**Where does my data live?**
Your profile and leads are files on your computer, outside the plugin. Claude processes them when
you run it, and job pages are fetched from the web, sometimes through a page-reading service.

**What if it can't find the hiring manager?**
It says so and offers the next best route: a peer, a recruiter, or the form alone.

---

## Internal FAQ

**What works today (1.1.1)?**
Profile setup, search across boards and the web, freshness and location filters, scoring,
application packages with form answers, and contact research with drafted messages.

**What is missing from the promise?**

| Promise | Gap today |
|---|---|
| "Already seen" roles are dropped | The skill reads `pipeline.json` but never creates or updates it, so a new user gets no memory between runs |
| It remembers what you sent and when to follow up | Closed in 1.4.0: the ledger records sent, contact and reply dates, and `/job-search status` lists what is due. It knows only what you tell it |
| You choose, and it learns why | No step to accept or reject a lead |
| A letter written for the role | Output repeats the profile ([#50](https://github.com/kjgarza/marketplace-claude/issues/50)) |
| "Find jobs for me" works for anyone | A person-specific `find-jobs` skill intercepts the request ([#53](https://github.com/kjgarza/marketplace-claude/issues/53)) |

**How will we know it works?**
Proposed measures; the targets are starting points, not results.

1. **Curation:** the user would act on at least 7 of every 10 leads shown.
2. **Live leads:** no closed role in the final list.
3. **Reachability:** at least 8 of 10 lead packs name a verified contact who is not an executive.
4. **Follow-through:** at least half of prepared packs are sent within 7 days.
5. **Outcome:** replies per application, compared with and without a direct message.

**What is the biggest risk?**
Producing more material than the user sends. Unsent packs cost effort and go stale as postings
close. So the plugin prepares only roles the user picked, and shows unsent packs before
searching for more.

**What is out of scope?**
Automatic applying or messaging, bulk applications, creating accounts, and getting around a
site's bot protection.

**How does this relate to `berlin-flats`?**
Same product shape, different market: find leads, curate, prepare the approach, the user sends,
then track. They share principles, not code. Flats are won on speed, jobs on fit and on
reaching a person.

**What is the order of work?**

1. Remove `find-jobs` (#53).
2. Write the ledger: create `pipeline.json` on first run, and record every lead and decision.
3. Record outreach: sent date, contact, reply, next follow-up. (Done in 1.4.0.)
4. Tailor the output to the role (#50), guarded by an eval.
5. Try it with one user who is not the author, and measure the five numbers above.

**What needs a decision?**

- Is this plugin the product, with the author's private pipeline moving onto it, or do the two
  stay separate? Work on both currently has to be done twice.
- Are the five measures and their targets the right ones?
