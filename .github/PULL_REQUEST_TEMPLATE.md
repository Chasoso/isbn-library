## Summary

-

## Related issue

- Related to #

Use `Closes #<issue-number>` only for the release PR from `develop` to `main` when the issue is fully complete.

## Changes

-

## Validation

- [ ] Secret scan
- [ ] Frontend lint
- [ ] Frontend typecheck
- [ ] Backend pytest with coverage
- [ ] Frontend tests
- [ ] Frontend build
- [ ] Playwright E2E
- [ ] CDK synth, if applicable

Commands run:

```text

```

## Independent review

- Status (choose one):
  - [ ] completed
  - [ ] unavailable
- Review focus: scope, correctness, regressions, security, privacy
- Findings and disposition:
- If unavailable, record the reason under Notes for reviewer.

## Safety confirmation

- [ ] No direct push to develop/main
- [ ] No `--no-verify`
- [ ] No secrets/tokens committed
- [ ] No unintended deployment changes
- [ ] No package/lock/CI changes unless required by this change
- [ ] Default tests remain no-network
- [ ] No destructive DynamoDB operations

## Notes for reviewer

-

