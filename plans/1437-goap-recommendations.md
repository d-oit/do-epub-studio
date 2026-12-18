# GOAP-1437 — Reader, offline and workflow follow-ups

**Status:** IN PROGRESS — six open acceptance items at reconciliation.
**Baseline:** main at `6c5ab4d`. GitHub tracks current issue state.

## Execution order

Start the two workflow fixes independently. The manual evidence checks can run
in parallel with either fix. Run the index regression against the cleaned index.
Each row links to its acceptance checklist. Record the tested revision and
result in the issue before updating this plan and the index together.

- [ ] [#1649](https://github.com/d-oit/do-epub-studio/issues/1649) — Dependabot readiness. Require successful checks on the reviewed head. Simulate stale results and owner blocks, verify label cleanup and preserve manual merge.
- [ ] [#1647](https://github.com/d-oit/do-epub-studio/issues/1647) — Harness selection. Compare automatic paths with explicit paths in a temporary Git repository. Include cross-profile renames and failed status probes.
- [ ] [#1650](https://github.com/d-oit/do-epub-studio/issues/1650) — Record an NVDA or VoiceOver journey in the [manual record](../docs/accessibility-manual-test-record.md). Reconcile [GOAP-1017](1017-goap-open-github-issues-1414-1419.md) against the observed results.
- [ ] [#1652](https://github.com/d-oit/do-epub-studio/issues/1652) — Attach a live Render run to [GOAP-314](314-goap-render-demo-login.md) covering API responses, login and readable EPUB content.
- [ ] [#1651](https://github.com/d-oit/do-epub-studio/issues/1651) — Reject repeated GOAP paths in the index. Test identical and conflicting rows while allowing distinct ADR and GOAP files to share a number.
- [ ] [#1653](https://github.com/d-oit/do-epub-studio/issues/1653) — Extract formatting, sync outcomes and annotation navigation in separate changes. Recheck the LOC warnings and preserve the behavior below.

## Merged recommendations

These are source changes recorded by merged PRs. The checks below describe
behavior to preserve when editing the same paths.

| Issues              | Merged PRs          | Regression check                                                                                                                                 |
| ------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| #1597, #1600, #1604 | #1608, #1614, #1635 | Start and stop activity through the public lifecycle. Delay a save across exit and acknowledge only uploaded reading days.                       |
| #1598, #1601, #1602 | #1610, #1612, #1638 | Enqueue during sync, wake before the retry deadline and simulate an unavailable conflict read. Preserve pending work and separate retry budgets. |
| #1599, #1615        | #1611, #1636        | Replace the session during teardown. Cache cleanup must preserve unsent edits and a newer session.                                               |
| #1603               | #1609, #1613        | Resolve the same Unicode title in local search and Worker lookup.                                                                                |
| #1616, #1617, #1618 | #1621, #1641, #1640 | Select both Pages API entry points, check task-specific guide routing and retain the documented push rules.                                      |
| #1619, #1620        | #1639, #1642        | Preview long Markdown notes before writing. Repeat an import and check stable IDs and conflict choices.                                          |

The [seven-domain audit](1023-goap-codebase-workflow-skills-release-audit.md)
records the earlier waves. [GOAP-1435](1435-goap-ai03-human-style-acceptance.md)
and [GOAP-1436](1436-goap-cloud-provider-qualification.md) retain the separate
human review and cloud qualification evidence.

## Exit criteria

Link each workflow regression test and each manual record from its issue.
Keep failed or skipped acceptance checks visible. Run
`node scripts/check-adr-index.mjs` and `node scripts/check-plan-references.mjs`
after editing the index. Confirm each referenced GOAP path occurs once.
