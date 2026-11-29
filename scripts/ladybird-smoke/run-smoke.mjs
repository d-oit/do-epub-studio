#!/usr/bin/env node
/**
 * Opt-in Ladybird alpha smoke harness (issue #1524).
 *
 * Drives the Ladybird WebDriver (`ladybird-driver`, see
 * https://github.com/LadybirdBrowser/ladybird/blob/master/Documentation/WebDriver.md)
 * over its W3C HTTP protocol against a deterministic, locally generated
 * fixture book built from the same content categories as the multilingual
 * reader corpus (`packages/testkit/src/multilingual-epub-factory.ts`).
 *
 * Evidence-gathering only: this is NOT a supported production browser target
 * and MUST NOT gate merges or releases. Without an explicitly configured
 * driver binary the harness exits 0 with a `skipped` verdict so normal CI is
 * unaffected.
 *
 * Usage:
 *   LADYBIRD_DRIVER_BIN=/path/to/ladybird-driver node scripts/ladybird-smoke/run-smoke.mjs
 *   node scripts/ladybird-smoke/run-smoke.mjs --driver-bin <path> [--port 9779] [--deadline-ms 120000]
 *
 * Artifacts (test-results/ladybird-smoke/):
 *   - report.json — machine-readable per-fixture verdicts + classification
 *   - screenshots/<fixture>.png — captured page screenshots
 *   - webdriver.log — driver stdout/stderr for manual triage
 *
 * Exit codes: 0 pass or skipped · 1 check failures · 2 harness/config error.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { FIXTURES, FIXTURE_CSS, FIXTURE_ORIGIN, FIXTURE_SCRIPT } from './fixtures.mjs';

/**
 * Fixture pages. Content mirrors the curated multilingual corpus categories
 * (RTL/bidi, vertical writing, CJK punctuation, ruby, embedded SVG/images) so
 * the experiment exercises the same user-visible reading behaviors without
 * needing the full application stack. Every string is static and
 * deterministic — no network, no binaries, no third-party content.
 */

/** Classifications reported for infrastructure-level outcomes. */
const OUTCOME = {
  PASS: 'pass',
  FAIL: 'fail',
  WEBDRIVER_UNSUPPORTED: 'webdriver-unsupported',
  ALPHA_INSTABILITY: 'alpha-instability',
  SKIPPED: 'skipped',
};

function parseCli() {
  const { values } = parseArgs({
    options: {
      'driver-bin': { type: 'string' },
      port: { type: 'string', default: '0' },
      'deadline-ms': { type: 'string', default: '120000' },
      'output-dir': { type: 'string' },
    },
    strict: false,
  });
  return {
    driverBin: values['driver-bin'] ?? process.env.LADYBIRD_DRIVER_BIN ?? '',
    port: Number(values.port),
    deadlineMs: Number(values['deadline-ms']),
    outputDir: values['output-dir'] ?? resolve(process.cwd(), 'test-results', 'ladybird-smoke'),
  };
}

async function pickFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

class WebDriverClient {
  constructor(base, deadline) {
    this.base = base;
    this.deadline = deadline;
  }

  async request(method, path, body) {
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(1000, this.deadline - Date.now())),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload === null) {
      throw Object.assign(new Error(`WebDriver ${method} ${path}: HTTP ${response.status}`), {
        webdriverStatus: response.status,
        payload,
      });
    }
    return payload.value;
  }

  async untilReady(deadline) {
    while (Date.now() < deadline) {
      try {
        await fetch(`${this.base}/status`, { signal: AbortSignal.timeout(500) });
        return true;
      } catch {
        await sleep(100);
      }
    }
    return false;
  }
}

async function waitForPollLoop(driver, deadline) {
  const ready = await driver.untilReady(deadline);
  if (!ready) throw new Error('WebDriver did not start before the deadline');
}

async function runChecks(driver, sessionId, fixture) {
  const results = [];
  const checks = [
    ...fixture.checks,
    {
      name: 'runtime-errors',
      script: 'return JSON.stringify(window.__smokeErrors);',
      expect: '[]',
      classification: 'application-defect',
    },
  ];
  for (const check of checks) {
    let verdict = OUTCOME.PASS;
    let classification = check.classification;
    let detail = '';
    try {
      const value = await driver.request('POST', `/session/${sessionId}/execute/sync`, {
        script: check.script,
        args: [],
      });
      if (value !== check.expect) {
        verdict = OUTCOME.FAIL;
        detail = `expected ${JSON.stringify(check.expect)}, got ${JSON.stringify(value)}`;
      }
    } catch (error) {
      verdict = OUTCOME.FAIL;
      classification = classifyWebDriverError(error);
      detail = String(error.message);
    }
    results.push({
      fixture: fixture.id,
      check: check.name,
      outcome: verdict,
      classification,
      detail,
    });
  }
  return results;
}

function classifyWebDriverError(error) {
  const message = String(error?.message ?? '');
  if (error?.webdriverStatus === 404 || /unknown command|unsupported/i.test(message)) {
    return OUTCOME.WEBDRIVER_UNSUPPORTED;
  }
  if (/crash|disconnected|ECONNRESET|socket hang up|aborted/i.test(message)) {
    return OUTCOME.ALPHA_INSTABILITY;
  }
  return OUTCOME.FAIL;
}

function writeFixtureFiles(root) {
  const pages = new Map();
  for (const fixture of FIXTURES) {
    const dirAttr = fixture.dir ? ` dir="${fixture.dir}"` : '';
    const html = `<!doctype html>
<html lang="${fixture.lang}"${dirAttr}>
<head><meta charset="utf-8"><title>${fixture.title}</title><link rel="stylesheet" href="/smoke.css"><script src="/smoke.js"></script></head>
<body><h1>${fixture.title}</h1>${fixture.body}</body>
</html>
`;
    pages.set(`/${fixture.id}.html`, html);
  }
  const map = { substitutions: [] };
  for (const [path, content] of pages) {
    const file = join(root, path.replace(/^\//, '').replaceAll('/', '_'));
    writeFileSync(file, content, 'utf8');
    map.substitutions.push({ url: `${FIXTURE_ORIGIN}${path}`, file, content_type: 'text/html' });
  }
  const cssFile = join(root, 'smoke.css');
  writeFileSync(cssFile, FIXTURE_CSS, 'utf8');
  map.substitutions.push({
    url: `${FIXTURE_ORIGIN}/smoke.css`,
    file: cssFile,
    content_type: 'text/css',
  });
  const jsFile = join(root, 'smoke.js');
  writeFileSync(jsFile, FIXTURE_SCRIPT, 'utf8');
  map.substitutions.push({
    url: `${FIXTURE_ORIGIN}/smoke.js`,
    file: jsFile,
    content_type: 'text/javascript',
  });
  const mapFile = join(root, 'resource-map.json');
  writeFileSync(mapFile, JSON.stringify(map, null, 2), 'utf8');
  return mapFile;
}

async function main() {
  const config = parseCli();
  mkdirSync(config.outputDir, { recursive: true });
  const logPath = join(config.outputDir, 'webdriver.log');
  const reportPath = join(config.outputDir, 'report.json');

  if (process.env.LADYBIRD_SMOKE_OFF === '1') {
    writeFileSync(
      reportPath,
      JSON.stringify({ status: OUTCOME.SKIPPED, reason: 'LADYBIRD_SMOKE_OFF=1' }, null, 2),
    );
    console.log('[ladybird-smoke] skipped: LADYBIRD_SMOKE_OFF=1');
    process.exit(0);
  }
  if (!config.driverBin) {
    writeFileSync(
      reportPath,
      JSON.stringify(
        {
          status: OUTCOME.SKIPPED,
          reason: 'no driver binary configured (set LADYBIRD_DRIVER_BIN)',
        },
        null,
        2,
      ),
    );
    console.log('[ladybird-smoke] skipped: no driver binary configured');
    process.exit(0);
  }

  const port = config.port > 0 ? config.port : await pickFreePort();
  const workDir = mkdtempSync(`${config.outputDir}/work-`);
  const resourceMap = writeFixtureFiles(workDir);
  const screenshotsDir = join(config.outputDir, 'screenshots');
  mkdirSync(screenshotsDir, { recursive: true });

  const driverLog = [];
  const deadline = Date.now() + config.deadlineMs;
  const driver = new WebDriverClient(`http://127.0.0.1:${port}`, deadline);

  const child = spawn(
    config.driverBin,
    [
      '--headless',
      '--listen-address',
      '127.0.0.1',
      '--port',
      String(port),
      '--resource-map',
      resourceMap,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.on('error', (error) => {
    driverLog.push(`[harness] driver spawn failed: ${error?.message}\n`);
  });
  child.stdout.on('data', (chunk) => driverLog.push(chunk));
  child.stderr.on('data', (chunk) => driverLog.push(chunk));

  let sessionId = null;
  let status = OUTCOME.PASS;
  const results = [];
  try {
    await waitForPollLoop(driver, deadline);
    const session = await driver.request('POST', '/session', {
      capabilities: { alwaysMatch: { 'ladybird:headless': true } },
    });
    sessionId = session.sessionId;
    await driver.request('POST', `/session/${sessionId}/timeouts`, {
      pageLoad: 30_000,
      script: 10_000,
    });

    for (const fixture of FIXTURES) {
      try {
        await driver.request('POST', `/session/${sessionId}/url`, {
          url: `${FIXTURE_ORIGIN}/${fixture.id}.html`,
        });
        results.push(...(await runChecks(driver, sessionId, fixture)));
        const screenshot = await driver.request('GET', `/session/${sessionId}/screenshot`);
        const png = Buffer.from(screenshot, 'base64');
        writeFileSync(join(screenshotsDir, `${fixture.id}.png`), png);
        results.push({
          fixture: fixture.id,
          check: 'screenshot-captured',
          outcome: png.byteLength > 0 ? OUTCOME.PASS : OUTCOME.FAIL,
          classification: 'alpha-instability',
          detail: `${png.byteLength} bytes`,
        });
      } catch (error) {
        results.push({
          fixture: fixture.id,
          check: 'page-load',
          outcome: OUTCOME.FAIL,
          classification: classifyWebDriverError(error),
          detail: String(error?.message ?? error),
        });
      }
    }
  } catch (error) {
    status =
      classifyWebDriverError(error) === OUTCOME.FAIL ? OUTCOME.FAIL : classifyWebDriverError(error);
    results.push({
      fixture: null,
      check: 'harness',
      outcome: OUTCOME.FAIL,
      classification: classifyWebDriverError(error),
      detail: String(error?.message ?? error),
    });
  } finally {
    if (sessionId !== null) {
      await driver.request('DELETE', `/session/${sessionId}`).catch(() => {});
    }
    child.kill('SIGTERM');
    await new Promise((res) => {
      child.once('exit', res);
      setTimeout(() => {
        child.kill('SIGKILL');
        res();
      }, 5_000);
    });
    rmSync(workDir, { recursive: true, force: true });
  }

  writeFileSync(logPath, driverLog.join(''), 'utf8');
  const failures = results.filter((r) => r.outcome !== OUTCOME.PASS);
  const finalStatus = status === OUTCOME.PASS && failures.length > 0 ? OUTCOME.FAIL : status;
  const report = {
    status: finalStatus,
    driverBin: createHash('sha256')
      .update(readFileSync(config.driverBin))
      .digest('hex')
      .slice(0, 12),
    generatedAt: new Date().toISOString(),
    summary: {
      total: results.length,
      passed: results.filter((r) => r.outcome === OUTCOME.PASS).length,
      failed: failures.length,
      webdriverUnsupported: results.filter(
        (r) => r.classification === OUTCOME.WEBDRIVER_UNSUPPORTED,
      ).length,
      alphaInstability: results.filter((r) => r.classification === OUTCOME.ALPHA_INSTABILITY)
        .length,
    },
    results,
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(
    `[ladybird-smoke] status=${finalStatus} passed=${report.summary.passed} failed=${report.summary.failed} webdriver-unsupported=${report.summary.webdriverUnsupported} alpha-instability=${report.summary.alphaInstability}`,
  );
  console.log(`[ladybird-smoke] report: ${reportPath}`);
  process.exit(finalStatus === OUTCOME.PASS || finalStatus === OUTCOME.SKIPPED ? 0 : 1);
}

main().catch((error) => {
  console.error(`[ladybird-smoke] harness error: ${error?.stack ?? error}`);
  process.exit(2);
});
