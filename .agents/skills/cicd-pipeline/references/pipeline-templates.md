# CI/CD Pipeline Templates

Reference templates for GitHub Actions workflows, security scanning, and multi-environment deployment.

## Basic CI Pipeline

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<sha>
      - name: Setup Node.js
        uses: actions/setup-node@<sha>
        with:
          node-version: '24'
          cache: 'pnpm'
      - run: pnpm install --frozen-lockfile
      - run: pnpm test:unit
```

## Multi-Environment Deployment

```yaml
name: Deploy

on:
  push:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<sha>
      - run: pnpm install --frozen-lockfile && pnpm test:unit

  build:
    needs: test
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<sha>
      - run: pnpm install --frozen-lockfile && pnpm build

  deploy-staging:
    needs: build
    runs-on: ubuntu-latest
    environment: staging
    steps:
      - run: echo "Deploy to staging"

  deploy-production:
    needs: deploy-staging
    runs-on: ubuntu-latest
    environment: production
    steps:
      - run: echo "Deploy to production"
```

## Deployment Strategies

- **Blue-Green** — deploy to blue (staging), run smoke tests, switch traffic, keep green for rollback.
- **Canary** — deploy to 10% of traffic, monitor metrics, increase if healthy, full rollout or rollback.
- **Rolling** — update one instance at a time, wait for health check, continue until all updated.

## Security Scanning & Testing in CI

- **Dependency Scanning:** `pnpm audit --audit-level=high` (always SHA-pin actions per `scripts/validate-workflows.sh`).
- **Secret Scanning:** Gitleaks via pinned commit SHA in `.pre-commit-config.yaml`.
- **Unit & Coverage Tests:** Upload coverage with `codecov/codecov-action@<sha>`; enforce floors in `coverage-thresholds.json`.
- **E2E Tests:** Run Playwright smoke/cross-browser suites with `actions/setup-node` `cache: 'pnpm'`.
