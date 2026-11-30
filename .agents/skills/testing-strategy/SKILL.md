---
version: "1.0.0"
name: testing-strategy
description: >
  Plan test pyramids, coverage goals, and Vitest/Playwright strategy across features. Not for React act()/mock debugging (use vitest-react-testing).
category: quality
allowed-tools: Read Grep Glob
license: MIT
---

# Testing Strategy

Design and implement comprehensive testing strategies for d.o.EPUB Studio.
Focus on **planning** what to test and **when**.
For test data builders, use the `testdata-builders` skill.

## When to Use

- Test planning for new features
- Deciding test pyramid ratios
- Vitest unit test strategy
- Playwright E2E coverage planning
- Coverage gap analysis

## Test Pyramid

```
       /\
      /  \
     / E2E \      <- 10% (critical paths)
    /--------\
   /Integration\  <- 20% (API, DB)
  /--------------\
 /     Unit       \ <- 70% (business logic)
/------------------\
```

## d.o.EPUB Studio Stack

### Unit Tests (Vitest)

```typescript
// Test business logic
import { describe, it, expect } from 'vitest';

describe('Permission Logic', () => {
  it('grants access to book owner', () => {
    const hasAccess = checkAccess(ownerId, bookId);
    expect(hasAccess).toBe(true);
  });
});
```

### Integration Tests

```typescript
// Test database operations
import { describe, it, expect, beforeAll } from 'vitest';

describe('Turso DB', () => {
  beforeAll(async () => {
    await setupTestDB();
  });

  it('creates book permission', async () => {
    const grant = await createGrant(userId, bookId, 'read');
    expect(grant.book_id).toBe(bookId);
  });
});
```

### E2E Tests (Playwright)

```typescript
// Test user flows
import { test, expect } from '@playwright/test';

test('user can read a book', async ({ page }) => {
  await page.goto('/books/test-book');
  await expect(page.locator('.reader')).toBeVisible();
});
```

## Coverage Goals

| Type | Target |
|------|--------|
| Business Logic | > 90% |
| API Routes | > 80% |
| UI Components | > 70% |
| Overall | > 80% |

## Quality Checklist

- [ ] Unit tests for business logic
- [ ] Integration tests for DB/API
- [ ] E2E tests for critical paths
- [ ] Coverage tracking
- [ ] No skipped tests for core flows
- [ ] CSP header tests assert no `unsafe-eval`/`unsafe-inline` in `script-src`
- [ ] CSP header tests assert `report-uri /api/csp-report` present
- [ ] Both full and minimal CSP variants validated

## Related Skills

- **vitest-react-testing** — Vitest + React 19 `act()` guard, mock hoisting, fork memory limits.
- **playwright-e2e** — Playwright cross-browser, PWA offline, axe WCAG, and Ladybird smoke specs.
- **testdata-builders** — Deterministic test data builders.

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "Unit tests cover the logic, so an E2E test for this flow is redundant." | The pyramid reserves E2E (10%) for critical paths — e.g. `page.goto('/books/test-book')` asserting `.reader` is visible — which unit tests cannot observe. |
| "Overall coverage is above 80%, so the feature is covered." | Targets are per-type: Business Logic > 90%, API Routes > 80%, UI Components > 70%. An 82% total can hide an uncovered permission check. |
| "The core flow is flaky, so I'll `test.skip` it for now." | The Quality Checklist forbids skipped tests for core flows — fix the race or the flow instead. |

## Red Flags

- [ ] `test.skip` / `it.skip` on a critical-path Playwright spec.
- [ ] A new business-logic module with no Vitest unit test (Business Logic target is > 90%).
- [ ] CSP tests validating only one variant — both full and minimal headers must be asserted.
- [ ] A CSP test that misses `report-uri /api/csp-report` or tolerates `unsafe-eval`/`unsafe-inline` in `script-src`.

## References

- `references/test-patterns.md` - Common patterns
- `references/e2e-guide.md` - Playwright setup
