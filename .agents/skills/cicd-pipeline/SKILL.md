---
version: "1.0.0"
name: cicd-pipeline
description: >
  Design and harden GitHub Actions, Lighthouse budgets, and CI/CD workflows. Not for Cloudflare resource bindings (use cloudflare-deployment).
category: workflow
allowed-tools: Read Write Edit Glob Grep Bash
license: MIT
---

# CI/CD Pipeline Skill

Design, implement, and maintain CI/CD pipelines for automated testing, deployment, and security scanning.

## When to Use

- Setting up new CI/CD pipelines
- Adding deployment stages
- Configuring security scanning
- Implementing deployment strategies
- Troubleshooting CI/CD failures

## Supported Platforms

| Platform | File | Use Case |
|----------|------|----------|
| GitHub Actions | `.github/workflows/*.yml` | GitHub-hosted repos |
| GitLab CI | `.gitlab-ci.yml` | GitLab-hosted repos |
| Forgejo Actions | `.gitea/workflows/*.yml` | Self-hosted Forgejo |

## Pipeline Patterns & Templates

See `references/pipeline-templates.md` for GitHub Actions CI, multi-environment deployment (Blue-Green, Canary, Rolling), dependency/secret scanning, unit/E2E testing, and `actions/setup-node` caching templates. Always SHA-pin third-party actions and validate with `./scripts/validate-workflows.sh`.

## Quality Gate Workflow

```yaml
name: Quality Gate

on: [pull_request]

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run lint

  typecheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run typecheck

  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm test

  build:
    needs: [lint, typecheck, test]
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run build
```

## Quality Checklist

- [ ] Pipeline runs on all relevant triggers
- [ ] Quality gates block bad merges
- [ ] Security scans run automatically
- [ ] Deployment is automated

## Lighthouse Performance Budgets

CI MUST enforce Lighthouse mobile preset with route-specific performance budgets. Remove `preset: "desktop"` from `.lighthouserc.json` to use the default mobile preset.

Define route-specific budgets in `.performance-budgets.json` under `routeBudgets`:

```json
{
  "routeBudgets": [
    { "route": "/catalog", "budgets": { "performance": 0.9, "lcp": 2500, "cls": 0.1 } },
    { "route": "/admin", "budgets": { "performance": 0.85, "lcp": 3000, "cls": 0.1 } },
    { "route": "/auth/login", "budgets": { "performance": 0.9, "lcp": 2000, "cls": 0.05 } },
    { "route": "/offline", "budgets": { "performance": 0.95, "lcp": 1500, "cls": 0.05 } }
  ]
}
```

Reference `.lighthouserc.json` for per-route URL configuration.

## Devcontainer Must Track the CI Toolchain

- **Node ≥22 is mandatory**: wrangler requires it and the CI matrix is 22/24 —
  a Node 20 base image dies at `worker#build`, far from the actual cause.
- **Playwright needs a matching distro for WebKit**: 1.63 ships no WebKit build
  for debian11 (only debian12/13), so base images must be bookworm+; the
  failure surfaces as a browser *download* error, not an image problem.

## Deploy-Platform File Cap (Cloudflare Pages)

- **Pages rejects any file >25 MiB at asset validation — after build passes.**
  Enforced by `scripts/check-bundle-budget.mjs` (`platformLimits`); SW
  `globIgnores` excludes precache only, never the upload (GOAP-273/#1188).

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "The pipeline is green, so the merge is safe." | In the Quality Gate workflow `build` MUST declare `needs: [lint, typecheck, test]` — without it the gates run in parallel and a failing typecheck can sit next to a passing build. |
| "The desktop Lighthouse preset is close enough." | CI MUST enforce the Lighthouse mobile preset with route-specific budgets — remove `preset: "desktop"` from `.lighthouserc.json` and define routes under `routeBudgets` in `.performance-budgets.json`. |
| "Node 20 in the devcontainer matches the CI examples." | Node ≥22 is mandatory (wrangler requires it) and the CI matrix is 22/24 — a Node 20 base image dies at `worker#build`, far from the actual cause. |

## Red Flags

- [ ] Quality-gate `build` job has no `needs: [lint, typecheck, test]`
- [ ] `.lighthouserc.json` still sets `preset: "desktop"`
- [ ] Devcontainer pins Node <22 or a pre-bookworm distro (Playwright 1.63 ships no WebKit for debian11)

## Summary

CI/CD pipelines automate the path from code to production.
