#!/usr/bin/env bats
# BATS tests for scripts/ladybird-smoke/run-smoke.mjs (issue #1524).
#
# The harness must be opt-in (no driver configured -> exit 0 "skipped"),
# produce a machine-readable report, pass against a conforming stub WebDriver
# driver, and fail (exit 1) with classified outcomes when a check fails.

setup() {
    SCRIPT="$BATS_TEST_DIRNAME/../ladybird-smoke/run-smoke.mjs"
    TEST_TMP="${BATS_TEST_TMPDIR:-${TMPDIR:-/tmp}}/ladybird-smoke-test-$$"
    mkdir -p "$TEST_TMP"
    OUT_DIR="$TEST_TMP/out"
    FIXTURES_MODULE="$BATS_TEST_DIRNAME/../ladybird-smoke/fixtures.mjs"
}

teardown() {
    rm -rf "$TEST_TMP"
}

write_stub_driver() {
    local fail_script="$1"
    local fail_runtime="${2:-false}"
    local unsupported="${3:-false}"
    cat > "$TEST_TMP/stub-driver.mjs" <<EOF
#!/usr/bin/env node
import { createServer } from 'node:http';
import { FIXTURES } from '$FIXTURES_MODULE';
const fail = ${fail_script};
const failRuntime = ${fail_runtime};
const unsupported = ${unsupported};
const runtimeErrorScript = 'return JSON.stringify(window.__smokeErrors);';
const expectations = new Map();
for (const fixture of FIXTURES) {
  for (const check of fixture.checks) {
    expectations.set(check.script, fail ? false : check.expect);
  }
}
expectations.set(runtimeErrorScript, failRuntime ? '["runtime error"]' : '[]');
let sessionCounter = 0;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const respond = (value) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ value }));
    };
    if (req.url === '/status') { respond({ ready: true }); return; }
    if (req.method === 'POST' && req.url === '/session') {
      sessionCounter += 1;
      respond({ sessionId: 'stub-' + sessionCounter });
      return;
    }
    if (req.method === 'POST' && req.url.endsWith('/execute/sync')) {
      if (unsupported) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ value: { error: 'unknown command' } }));
        return;
      }
      const payload = JSON.parse(body || '{}');
      respond(expectations.has(payload.script) ? expectations.get(payload.script) : true);
      return;
    }
    if (req.method === 'GET' && req.url.endsWith('/screenshot')) {
      respond('c3R1Yi1wbmc=');
      return;
    }
    respond(null);
  });
});
server.listen(Number(process.env.STUB_PORT), '127.0.0.1', () => {
  process.stdout.write('ready\n');
});
EOF
    chmod +x "$TEST_TMP/stub-driver.mjs"
}

@test "fails when a fixture captures page runtime errors" {
    write_stub_driver "false" "true"
    run run_harness 19743
    [ "$status" -eq 1 ]
    grep -q '"status": "fail"' "$OUT_DIR/report.json"
    grep -q '"check": "runtime-errors"' "$OUT_DIR/report.json"
    grep -q '"outcome": "fail"' "$OUT_DIR/report.json"
    grep -q '"classification": "application-defect"' "$OUT_DIR/report.json"
}

@test "fails when WebDriver reports a check as unsupported" {
    write_stub_driver "false" "false" "true"
    run run_harness 19744
    [ "$status" -eq 1 ]
    grep -q '"status": "fail"' "$OUT_DIR/report.json"
    grep -q '"webdriverUnsupported": [1-9]' "$OUT_DIR/report.json"
    grep -q '"classification": "webdriver-unsupported"' "$OUT_DIR/report.json"
}

run_harness() {
    local port="$1"
    STUB_PORT="$port" node "$TEST_TMP/stub-driver.mjs" > "$TEST_TMP/driver.log" 2>&1 &
    DRIVER_PID=$!
    for _ in $(seq 1 50); do
        grep -q ready "$TEST_TMP/driver.log" && break
        sleep 0.1
    done
    if node "$SCRIPT" --driver-bin "$TEST_TMP/stub-driver.mjs" --port "$port" \
        --deadline-ms 20000 --output-dir "$OUT_DIR" > "$TEST_TMP/harness.log" 2>&1; then
        rc=0
    else
        rc=$?
    fi
    kill "$DRIVER_PID" 2>/dev/null || true
    wait "$DRIVER_PID" 2>/dev/null || true
    return "$rc"
}

@test "skips with exit 0 and a skipped report when no driver is configured" {
    unset LADYBIRD_DRIVER_BIN || true
    run node "$SCRIPT" --output-dir "$OUT_DIR"
    [ "$status" -eq 0 ]
    [[ "$output" == *"skipped"* ]]
    grep -q '"status": "skipped"' "$OUT_DIR/report.json"
}

@test "skips when LADYBIRD_SMOKE_OFF=1 even with a driver configured" {
    LADYBIRD_SMOKE_OFF=1 run node "$SCRIPT" --driver-bin /nonexistent --output-dir "$OUT_DIR"
    [ "$status" -eq 0 ]
    grep -q '"status": "skipped"' "$OUT_DIR/report.json"
}

@test "passes against a conforming stub driver and records every fixture" {
    write_stub_driver "false"
    run run_harness 19741
    [ "$status" -eq 0 ]
    grep -q '"status": "pass"' "$OUT_DIR/report.json"
    grep -q '"failed": 0' "$OUT_DIR/report.json"
    for fixture in ar-rtl he-rtl ja-vertical zh-ruby svg-image mixed-bidi; do
        grep -q "\"fixture\": \"$fixture\"" "$OUT_DIR/report.json"
    done
    [ -f "$OUT_DIR/screenshots/ar-rtl.png" ]
    [ -f "$OUT_DIR/webdriver.log" ]
}

@test "fails with exit 1 and classified outcomes when a check fails" {
    write_stub_driver "true"
    run run_harness 19742
    [ "$status" -eq 1 ]
    grep -q '"status": "fail"' "$OUT_DIR/report.json"
    grep -q '"outcome": "fail"' "$OUT_DIR/report.json"
    grep -q '"classification": "application-defect"' "$OUT_DIR/report.json"
}
