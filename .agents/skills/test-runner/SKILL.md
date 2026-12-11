---
version: "1.0.0"
name: test-runner
description: >
  Execute tests, analyze results, and diagnose failures across any testing framework.
  Use when running test suites, debugging failing tests, or configuring CI/CD testing pipelines.
category: quality
allowed-tools: Read Write Edit Glob Grep Bash
license: MIT
---

# Test Runner Skill

Execute tests, analyze results, and diagnose failures across any testing framework.

## When to Use

- Running test suites (unit, integration, E2E)
- Debugging failing tests
- Configuring CI/CD testing pipelines
- Adding new test coverage
- Performance testing

## Supported Frameworks

| Language | Frameworks |
|----------|------------|
| JavaScript/TypeScript | Vitest, Jest, Playwright, Mocha |
| Python | pytest, unittest |
| Rust | cargo test |
| Go | go test |

## Test Execution Patterns

### Quick Test Run

```bash
# Run all tests
npm test

# Run specific test file
npm test -- src/api/auth.test.ts

# Watch mode
npm test -- --watch
```

### Debugging Failing Tests

```bash
# Run with verbose output
npm test -- --verbose

# Run single test
npm test -- --testNamePattern="exact test name"

# Debug with Node inspector
node --inspect-brk node_modules/.bin/vitest run
```

## Result Analysis

### Interpreting Test Output

```
PASS  src/api/auth.test.ts (5.2 s)
  ✓ should authenticate valid user (3 ms)
  ✓ should reject invalid credentials (2 ms)
  ✕ should handle rate limiting (10 ms)

FAIL src/api/payment.test.ts (3.1 s)
  ✕ should process payment (20 ms)
    expect(received).toBe(expected)
    Expected: "completed"
    Received: "pending"
```

### Common Failure Patterns

| Pattern | Likely Cause | Solution |
|---------|--------------|----------|
| Timeout | Async not awaited | Add `await` or increase timeout |
| Null reference | Mock not provided | Add mock to test setup |
| Snapshot mismatch | UI changed | Update snapshot or fix implementation |
| Flaky test | Race condition | Add wait or fix timing issue |

## Test Organization

### AAA Pattern

```typescript
describe('Authentication', () => {
  it('should authenticate valid user', () => {
    // Arrange
    const credentials = { email: 'test@example.com', password: 'password123' };

    // Act
    const result = authService.login(credentials);

    // Assert
    expect(result).toBeTruthy();
    expect(result.token).toBeDefined();
  });
});
```

## Mock Strategies

### Common Mocks

```typescript
// Mock external service
jest.mock('../services/external-api');

// Mock environment
process.env.NODE_ENV = 'test';

// Mock file system
jest.mock('fs', () => ({
  readFileSync: jest.fn(),
}));

// Mock date
jest.useFakeTimers();
```

## Coverage Analysis

### Interpreting Coverage Reports

| Metric | Target | Meaning |
|--------|--------|---------|
| Line | 80%+ | Code lines executed |
| Branch | 75%+ | Conditional paths taken |
| Function | 80%+ | Functions called |

### Improving Coverage

1. **Identify gaps** - Review uncovered lines
2. **Add edge cases** - Test error paths
3. **Mock wisely** - Don't over-mock real logic

## CI/CD Integration

### GitHub Actions

```yaml
test:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - name: Run tests
      run: npm test -- --coverage
    - name: Upload coverage
      uses: codecov/codecov-action@v4
```

### Quality Gates

```bash
# Fail if coverage below threshold
npm test -- --coverage --coverageThreshold='{"global":{"branches":80}}'

# Fail on first error
npm test -- --bail
```

## d.o.EPUB Studio Specific

### Test Suites

| Suite | Command | Purpose |
|-------|---------|---------|
| Unit | `npm run test:unit` | Component logic |
| Integration | `npm run test:integration` | API/DB integration |
| E2E | `npm run test:e2e` | Full user flows |

### Required Test Coverage

- [ ] Authentication flow
- [ ] Permission checks
- [ ] EPUB parsing
- [ ] CFI navigation
- [ ] Offline sync

## Debugging Tips

### Failure Closure Loop

1. Read full output and collect every failure and warning; the first diagnostic is not the whole result.
2. Select/load the matching skill with `node scripts/harness/select.mjs --explain` before fixing.
3. Fix all actionable findings, including pre-existing/unrelated ones; no retries, timeouts, snapshots, skips, or suppressions may mask root causes.
4. Rerun the failed sensor/test and affected callers, then recorded do-harness verification and the full quality gate.
5. An inconclusive run or external blocker is not green; diagnose or stop without claiming completion.

### Common Issues

| Issue | Fix |
|-------|-----|
| "Cannot find module" | Check path, install dependencies |
| "Async callback not called" | Add done() or return promise |
| "Expected X, got Y" | Check mock implementation |

## Integration

- **testing-strategy**: Design test approach
- **testdata-builders**: Create test fixtures
- **cicd-pipeline**: CI/CD test configuration

## Running the Repo Quality Gate

- **Never run two `scripts/quality_gate.sh` instances concurrently**: they
  share `<pkg>/coverage/.tmp`, so vitest dies with `ENOENT coverage-*.json` /
  "Something removed the coverage directory" — the message blames a deleted
  directory, the cause is a second gate. The script now holds an exclusive
  `flock` and refuses concurrent runs; `pgrep -f quality_gate` shows any live one.
- **`Terminated` / exit 143 means the task was signalled, not linted or
  tested**: treat it as environmental (competing processes, memory pressure)
  and check for other gate processes before debugging the code.
- **The gate aggregates failures instead of stopping at the first one** — a
  tail showing `✗ Workflow validation FAILED` is *not* proof the run ended.
  Wait for the process to exit (final summary banner) before starting another.

## Quality Checklist

- [ ] Tests are deterministic (no flakiness)
- [ ] Tests run fast (< 100ms each)
- [ ] Clear test names describe behavior
- [ ] Proper AAA structure
- [ ] Good coverage of edge cases

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "I only touched one file, so running that one test file is enough." | The gate aggregates `npm run test:unit`, `test:integration`, and `test:e2e` with coverage thresholds; the required suites (auth flow, permission checks, EPUB parsing, CFI navigation, offline sync) are only proven by the full run. |
| "`Terminated` / exit 143 means my change broke the tests." | It means the task was signalled, not linted or tested — check `pgrep -f quality_gate` for a competing `scripts/quality_gate.sh` (they share `<pkg>/coverage/.tmp`) before debugging code. |
| "The test is flaky, so I'll raise the timeout." | Flakiness is a race condition in the test or the code. Fix the missing `await`/timing instead of masking it — the Quality Checklist requires deterministic tests. |

## Red Flags

- [ ] Starting `scripts/quality_gate.sh` while `pgrep -f quality_gate` still lists a live instance.
- [ ] Reading a tail that shows `✗ Workflow validation FAILED` and treating it as the end of the run (the gate aggregates failures; wait for the final summary banner).
- [ ] A test that only passes on re-run — that is a race condition, not "flakiness".
- [ ] Mocks standing in for the logic under test instead of stubbing the external service.

## Summary

Effective test execution requires understanding frameworks, analyzing failures, and integrating with CI/CD.
