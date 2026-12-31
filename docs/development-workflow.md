# Development Workflow

`isbn-library` uses an issue-first Codex workflow.

## Branch model

```text
Issue
  ↓
issue branch
  ↓
PR
  ↓
develop
  ↓
release PR
  ↓
main
  ↓
deployment
```

- `develop` is the normal integration branch.
- `main` is the release and production branch.
- Feature, fix, chore, and docs branches should target `develop`.
- Do not open feature PRs directly against `main`.
- CI runs on `pull_request` to `develop` and `main`.
- Deploy runs only on `push` to `main`.
- Manual workflow dispatch remains available for maintenance and debugging.

## Issue rules

- Before starting an Issue, record the current branch, `HEAD`, and working-tree status. If the tree is not clean, stop without changing files or branches and report those details.
- Run `git fetch origin`. If it fails, do not use a possibly stale `origin/develop` or continue. Do not switch, create, or update local branches or change files; report the current branch, `HEAD`, and working-tree status, then stop.
- After a successful fetch, create local `develop` tracking `origin/develop` if it does not exist; otherwise update it with fast-forward only. If it cannot fast-forward, stop without changing local branches or files and report the current branch, `HEAD`, and working-tree status.
- Create the Issue branch from the updated `develop`.
- Read the full issue body before implementation.
- Treat the issue as the implementation spec.
- Respect `Scope`, `Out of scope`, `Acceptance criteria`, and `Validation`.
- Keep unrelated work out of the same branch or PR.
- Use `1 Issue = 1 branch = 1 PR` by default.

## Release PRs

- Feature PRs into `develop` should use `Related to #<issue-number>`.
- Release PRs from `develop` to `main` may use `Closes #<issue-number>` only when the issue is fully complete.
- Run the required validation again before opening the release PR.

## Validation

The default quality gates are:

- secret scan
- frontend lint
- frontend typecheck
- backend pytest with coverage
- frontend tests
- frontend build
- Playwright E2E
- CDK synth when the local Python environment is ready

The default gate stays no-network. External API calls should be mocked.

## Independent review before a PR

- Have one subagent review the final diff in read-only mode. Provide the full Issue, acceptance criteria, and final diff.
- Ask the reviewer to check scope, correctness, regressions, security, and privacy, and to report findings with file paths, line numbers, and reasons.
- The subagent must not edit files or commit.
- Review every finding. Fix valid in-scope problems and rerun relevant validation. Record findings and their disposition in the PR.
- If a subagent is unavailable, perform the existing self-review and record the reason under `Notes for reviewer` in the PR.
