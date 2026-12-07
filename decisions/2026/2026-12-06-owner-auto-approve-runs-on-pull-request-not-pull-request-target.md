---
date: "2026-12-06"
title: "Owner auto-approve runs on pull_request, not pull_request_target"
decided_by: "Chey (owner: get the PR flow working again); built by Claude Opus 5.5"
areas: ["ci"]
supersedes: []
---
## 2026-12-06 — Owner auto-approve runs on pull_request, not pull_request_target
**Decided by:** Chey (the owner asked to get the PR flow working again); built by Claude Opus 5.5

**Decision:** `.github/workflows/owner-approve.yml` now triggers on `pull_request`
(the same activity types as before) instead of `pull_request_target`. Nothing else in
the job changed. It still checks that the PR author is the owner and that the head
branch is in this repository, and it still makes one API call to approve the PR.

**Why:**
- **GitHub blocks the old trigger.** From 2026-12-02 GitHub enforces a default Actions
  policy that blocks `pull_request_target` on public repositories that have no event
  policy of their own.
- **Every run failed.** All five PRs opened on 2026-12-05 hit `startup_failure`, so none
  was approved, and the ruleset's one-approval rule blocked every merge without `--admin`.
- **GitHub recommends `pull_request`.** Its guidance is to use `pull_request` when a
  workflow needs no secrets, and this job needs none.
- **The scopes are right.** A branch in this repository gets the requested
  `pull-requests: write`; a fork gets a read-only token.
- **No settings change.** Allowing `pull_request_target` would mean a repo-level Actions
  policy, which is an infrastructure setting (B9) and weaker than GitHub's default.

**Implications:**
- **The workflow file comes from the PR's merge ref.** Anyone who can push a branch here
  could edit it, so with write access a collaborator could make it approve their own PR.
  Today only the owner has write access. If collaborators are added, move the approval
  behind a policy or drop this workflow.
- **Waiting PRs need a new event.** A PR opened before this change needs one to be
  approved: close and reopen it, or push to it.
