---
description: Work a backlog task through plan → implement → PR
argument-hint: <task-id> (e.g. M0-B04)
---

Work task **$ARGUMENTS** through the three-phase workflow in
[CLAUDE.md](../../CLAUDE.md). Do not skip to implementation.

## Phase 1 — Plan

1. Read the **full acceptance-criteria row** for $ARGUMENTS in `tasks/backlog/`, not
   just the title.
2. Read every doc the task cites. The money algorithms are already resolved in
   `docs/domain/` — implement the specification, do not re-derive it.
3. Check scope and overlap:
   - Does a `type:contract` task block this?
   - Does it touch a module shared by other features (the occurrence-dedupe
     module serves both Safe to Spend and the Timeline)?
   - Are its dependencies merged?
4. **State the plan and stop.** Flag anything ambiguous in the criteria, and
   ask when two readings would produce materially different work.

## Phase 2 — Implement

1. Branch: `<type>/<task-id-lowercase>-<slug>`.
2. **Capture the test baseline first**, before changing anything. Record the
   actual pass/fail/skip counts — the PR reports baseline against after, and
   estimating defeats the point. *(No suite until M0-B04; say so rather than
   inventing numbers.)*
3. Failing test first for anything in `lib/core`.
4. Implement **only** this task. Found something else? File or note it — do not
   grow the PR.
5. Commit the work, then have it checked by agents that did not write it. Give
   them the task ID and the base, not your opinion of the result. The base is
   `origin/main` after a `git fetch`, or the parent branch if this one is
   stacked:
   1. The `spec-checker` agent and the `/code-review` skill, without `--fix`.
      Both only read, so they can run together.
   2. Handle the findings by the rules below, and commit.
   3. If you started the local database for the baseline, run `make db-down`.
      If it was there before you, or holds data you did not create, ask the user
      first: `test-verifier` leaves such a database alone, and the database
      suites would not run.
   4. The `test-verifier` agent, alone, with the baseline counts. It edits
      files temporarily, so change nothing while it runs. Note
      `git rev-parse HEAD` first. Afterwards it must be the same and
      `git status --porcelain` empty; if not, stop and show the user.
   5. Handle its findings by the same rules. If a suite the task needs did not
      run, that is a gap to close, not a pass.
6. Run `npm audit --audit-level=high --omit=dev`.
7. Mark every acceptance criterion PASS / FAIL / PARTIAL with a reason, using
   the reports as evidence. You are still responsible for the result: open the
   lines they cite.

For a change with no behaviour, such as docs or config, skip the agents, run
`npm run verify`, and say so in the PR.

### When a check finds something

You fix it. The checkers never do.

| Finding | What to do |
|---|---|
| Spec: FAIL or PARTIAL | Fix it, then rerun `spec-checker`. If the criterion itself is wrong, stop and ask the user |
| Code review: a real bug | Write a test that fails because of it, fix it, then review the fix |
| Tests: a suite fails | Fix the code, never weaken the test, then rerun `test-verifier`. If the baseline had the same failure, report it instead |
| Tests: a deliberate break was not caught | Add the missing test, then repeat that break to prove the test catches it |
| Any fix to app code after `test-verifier` ran | Rerun the affected suites, and `spec-checker` and `/code-review` on that fix |
| A bug that was there before this task | File it. Do not grow the PR |
| You think the finding is wrong | Do not drop it. Put it on the disputed list with your reason |

- Every rerun is a **new** agent, so the earlier report does not influence it.
- **After two rounds of fixes, if a check still fails, stop** and bring it to the
  user. The plan or the criterion is probably wrong.
- **Before pushing, show the user the disputed list**, even when it is empty.
  They decide each one. Record the decisions in the PR.

## Phase 3 — Pull request

Fill in `.github/pull_request_template.md` completely. The sections that get
skipped and must not be:

- **Acceptance criteria validation** — each one marked, no invented results
- **Test results** — baseline vs after, every delta explained
- **Test recipes** — one per AC, with negative cases. If a recipe cannot be
  written, the AC is not ready to ship
- **Misalignments** — conflicts found, and how they were resolved

Then update progress:

```bash
# tick the task in tasks/backlog/m*.md, then
python scripts/update-progress.py
```

## Throughout

Report what actually happened. Do not fabricate a test count, a coverage
figure, or a SHA. If a gate is red, say so with the output. If you add an
assertion, prove it catches the thing by deliberately breaking that thing.
