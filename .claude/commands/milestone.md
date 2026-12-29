---
description: The one command for the whole workflow. Plans a milestone from requirements, builds its next task, or checks a finished one
argument-hint: <requirements or a path to them | M8 | M8-B07>
---

Input: $ARGUMENTS

Work out which stage this is, say so in one line, and do that stage only.

| Input | Stage |
|---|---|
| Requirements, or a path to them | **A. Plan** the milestone |
| A milestone with no backlog file, such as `M10` | **A. Plan**, after asking for the requirements |
| A milestone with unfinished tasks | **B. Build** its next task |
| A task ID, such as `M8-B07` | **B. Build** that task |
| A milestone with every task merged | **C. Check** the milestone |
| Nothing | The first milestone in `tasks/milestones.md` that is not finished |

## A. Plan the milestone

Write no application code. The output is a backlog file that someone who was not
in this conversation could implement correctly.

1. Read the requirements in full, then the docs and code they touch. List what
   is missing, ambiguous, or in conflict with the product spec, the domain docs,
   or an ADR.
2. Ask where two readings would produce materially different work. Settle the
   rest with the obvious choice and list it as an assumption.
3. Show the plan:
   - the goal, and exit criteria that prove the requirements are met
   - the tasks in build order: ID, title, dependencies, one line each
   - a table mapping **every requirement to the task that covers it**. One with
     no task is a gap: add a task, or agree with the user that it is out of scope
   - assumptions, and what is out of scope
4. **Stop until the user approves.**
5. Write `tasks/backlog/m<N>-<slug>.md` in the format of the existing files.
   Each task must meet the
   [Definition of Ready](../../workflow/07-definition-of-ready-and-done.md#definition-of-ready).
   Money rules go in `docs/domain/` with a worked example, and the task cites
   them. Contract tasks come before the frontend tasks that need them.
6. Run `python scripts/update-progress.py` and `npm run lint:md`.

## B. Build one task

1. If no task was named, choose the first unfinished one whose dependencies are
   merged, following the order in the backlog file's notes. A ticked box can sit
   on an unmerged branch, so check `gh pr list` and `origin/main` too. If open
   PRs block every remaining task, name them and stop.
2. Follow [task.md](task.md) for that task from start to finish, including its
   stop for plan approval and its three checks.
3. Before pushing, show the check results and the disputed findings, and ask to
   push and open the PR.
   Never merge.

One task per run. Each deserves a fresh context, and the next one often needs
this PR merged first.

## C. Check the milestone

1. Run the `spec-checker` agent on the milestone's exit criteria.
2. Open the lines it cites for anything not PASS, and settle each UNVERIFIED
   item by running the command it names.
3. If all are met, tick the exit criteria on a branch and offer a PR. Otherwise
   propose a task for each gap, and add them once the user approves.

## Finish

End with what was done, what the user needs to do, such as review or merge a PR,
and the exact command to run next in a new session.
