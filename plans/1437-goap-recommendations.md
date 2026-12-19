# GOAP-1437 — Reader, offline and workflow follow-ups

**Status:** IN PROGRESS — six prior items and eight new follow-ups.
**Baseline:** main at `cf7e28c`. GitHub tracks current issue state.

## Review progress

- [x] Reconciled the six earlier items with [PR #1655](https://github.com/d-oit/do-epub-studio/pull/1655). It proposes fixes for #1647, #1649 and #1651. Keep all three open pending merge and regression evidence.
- [x] Checked the [live demo run](https://github.com/d-oit/do-epub-studio/actions/runs/50264368795) outcome reported in that PR. Two tests failed and nine did not run. Repeat the feature text and admin login checks before accepting #1652.
- [x] Compared Playwright discovery from the E2E workspace and the root. The same conformance spec listed 49 cases without named projects and 126 project cases respectively. These are discovery counts only.
- [x] Compared explicit harness selection for the root Playwright config and a search spec. Only the spec selected integration-e2e. Profile consistency passed despite this gap.
- [x] Reproduced both #1656 failures with temporary Vitest probes. At 300 ms an empty spine still reported busy. Clearing the query before a pending section resolved restored one stale hit. The existing 17 hook tests passed.
- [x] Ran all three existing in-book search cases on alternate Chromium 158 with video disabled. Input, close and no matches passed. Positive passage navigation remains open in #1657.

## Reader and library

- [x] [#1656](https://github.com/d-oit/do-epub-studio/issues/1656) — Invalidate pending section loads on reset and settle an empty spine. Use deferred loads to prove stale hits cannot return or end the next search. (Fixed and merged: every dependency transition advances the generation; the empty spine settles as a localized "unavailable" error; five permanent hook tests and a panel integration test pin the behavior — see the issue.)
- [ ] [#1657](https://github.com/d-oit/do-epub-studio/issues/1657) — Reproduce wrapped result overlap at narrow widths. Test keyboard and pointer navigation to a known chapter passage in a generated EPUB, including the final result.
- [ ] [#1662](https://github.com/d-oit/do-epub-studio/issues/1662) — After #1656 and #1657, continue past hit 50 in reading order. Test reverse load order, a single chapter with 51 matches and a query change between pages.
- [ ] [#1658](https://github.com/d-oit/do-epub-studio/issues/1658) — Independently surface recent unfinished books before pagination. Check an older read among 50 newer titles, account isolation, grant expiry and stable page boundaries.

## Agent workflow

- [ ] [#1659](https://github.com/d-oit/do-epub-studio/issues/1659) — Select integration-e2e for the root Playwright config alone. Repeat the explicit probe after #1647 and check mixed changes for duplicate commands.
- [ ] [#1660](https://github.com/d-oit/do-epub-studio/issues/1660) — Run the conformance recipe from the root. Confirm named projects in discovery and record an executed case separately.
- [ ] [#1661](https://github.com/d-oit/do-epub-studio/issues/1661) — Align the agents-md template with the generated catalog in AGENTS.md. Verify the pointer and reject the obsolete example without banning other tables.
- [ ] [#1663](https://github.com/d-oit/do-epub-studio/issues/1663) — Resolve browser readiness through the locked Playwright CLI. Verify cold, warm, stale and custom caches and retain hard failures.

## Earlier acceptance items

Start the two workflow fixes independently. The manual evidence checks can run
in parallel with either fix. Run the index regression against the cleaned index.
Each row links to its acceptance checklist. Record the tested revision and
result in the issue before updating this plan and the index together.

- [x] [#1649](https://github.com/d-oit/do-epub-studio/issues/1649) — Dependabot readiness. (Merged via PR #1655; fixture-driven suite covers stale results and owner blocks.) Require successful checks on the reviewed head. Simulate stale results and owner blocks, verify label cleanup and preserve manual merge.
- [x] [#1647](https://github.com/d-oit/do-epub-studio/issues/1647) — Harness selection. (Merged via PR #1655; NUL-delimited parsing plus hard failure on status-probe errors.) Compare automatic paths with explicit paths in a temporary Git repository. Include cross-profile renames and failed status probes.
- [ ] [#1650](https://github.com/d-oit/do-epub-studio/issues/1650) — Record an NVDA or VoiceOver journey in the [manual record](../docs/accessibility-manual-test-record.md). Reconcile [GOAP-1017](1017-goap-open-github-issues-1414-1419.md) against the observed results.
- [x] [#1652](https://github.com/d-oit/do-epub-studio/issues/1652) — Attach a live Render run (closed with the dispatched-run receipt; remediation evidence in GOAP-314) to [GOAP-314](314-goap-render-demo-login.md) covering API responses, login and readable EPUB content.
- [x] [#1651](https://github.com/d-oit/do-epub-studio/issues/1651) — Reject repeated GOAP paths (merged via PR #1655, plus the H1 fallback for misnamed records) in the index. Test identical and conflicting rows while allowing distinct ADR and GOAP files to share a number.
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
