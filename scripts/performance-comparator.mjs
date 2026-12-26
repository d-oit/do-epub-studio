import fs from 'node:fs';
import path from 'node:path';

/**
 * Issue #1711: Validated comparator for performance budgets.
 *
 * Distinguishes measured / unavailable / unmeasured. Never treats missing
 * instrumentation as successful zero latency. Rejects null, NaN, Infinity,
 * negative, and over-budget values for every required metric.
 */

export class BudgetViolationError extends Error {
  constructor(metric, value, limit, reason) {
    super(
      reason === 'over-budget'
        ? `Metric "${metric}" value ${value}ms exceeds budget ${limit}ms`
        : `Metric "${metric}" is ${reason} (value: ${value}, limit: ${limit}ms)`,
    );
    this.name = 'BudgetViolationError';
    this.metric = metric;
    this.value = value;
    this.limit = limit;
    this.reason = reason;
  }
}

/**
 * Validates a single metric value against its budget.
 * @returns {{ status: 'pass' | 'fail', value: number | null, limit: number, reason?: string }}
 */
export function compareMetric(value, limit, metricName) {
  if (value === undefined || value === null) {
    return { status: 'fail', value: null, limit, reason: 'missing' };
  }
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return { status: 'fail', value: null, limit, reason: 'nan' };
  }
  if (!Number.isFinite(value)) {
    return { status: 'fail', value: null, limit, reason: 'infinite' };
  }
  if (value < 0) {
    return { status: 'fail', value, limit, reason: 'negative' };
  }
  if (value > limit) {
    return { status: 'fail', value, limit, reason: 'over-budget' };
  }
  return { status: 'pass', value, limit };
}

/**
 * Compares all required startup metrics against budgets.
 * @param {Record<string, number | null | undefined>} metrics
 * @param {Record<string, number>} budgets
 * @param {string[]} requiredMetrics
 * @returns {{ results: Array<object>, allPassed: boolean }}
 */
export function compareStartupMetrics(metrics, budgets, requiredMetrics) {
  const results = [];
  let allPassed = true;

  for (const key of requiredMetrics) {
    const limit = budgets[key];
    if (limit === undefined || limit === null) {
      results.push({
        metric: key,
        status: 'fail',
        value: metrics[key] ?? null,
        limit: null,
        reason: 'no-budget-defined',
      });
      allPassed = false;
      continue;
    }
    const result = compareMetric(metrics[key], limit, key);
    results.push({ metric: key, ...result });
    if (result.status === 'fail') allPassed = false;
  }

  return { results, allPassed };
}

// CLI entry point
if (import.meta.url === `file://${process.argv[1]}`) {
  const [metricsDir] = process.argv.slice(2);
  if (!metricsDir) {
    console.error('Usage: node performance-comparator.mjs <metrics_dir>');
    process.exit(1);
  }

  const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const budgetsPath = path.join(rootDir, '.performance-budgets.json');
  const budgets = JSON.parse(fs.readFileSync(budgetsPath, 'utf8'));
  const metricsPath = path.join(path.resolve(metricsDir), 'startup-metrics.json');

  if (!fs.existsSync(metricsPath)) {
    console.error(`FATAL: startup-metrics.json not found at ${metricsPath}`);
    console.error('Missing instrumentation must not be treated as success.');
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
  const metrics = raw.startupTime ?? raw;

  const requiredMetrics = ['fcp', 'reader-fcp', 'chapter-switch', 'offline-rehydrate'];
  const { results, allPassed } = compareStartupMetrics(
    metrics,
    budgets.startupTime ?? {},
    requiredMetrics,
  );

  console.log('\n## Performance Budget Enforcement\n');
  console.log('| Metric | Value (ms) | Limit (ms) | Status | Reason |');
  console.log('| :--- | :--- | :--- | :--- | :--- |');
  for (const r of results) {
    const icon = r.status === 'pass' ? '✅' : '❌';
    const val = r.value !== null ? r.value.toFixed(2) : 'N/A';
    const lim = r.limit !== null ? r.limit : 'N/A';
    const reason = r.reason ?? '-';
    console.log(`| ${r.metric} | ${val} | ${lim} | ${icon} | ${reason} |`);
  }
  console.log('');

  if (!allPassed) {
    console.error('❌ Performance budget violations detected. Failing CI.');
    process.exit(1);
  }
  console.log('✅ All performance budgets passed.');
  process.exit(0);
}
