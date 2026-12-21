/**
 * Tests for the do-harness selection engine (issue #1492).
 *
 * No network, no real git: changed paths are always supplied explicitly as
 * fixture lists. Drift tests run the consistency validator against temporary
 * copies of the manifest / sensor pack. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  writeFileSync,
  rmSync,
  copyFileSync,
  readFileSync,
  appendFileSync,
  chmodSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  loadManifest,
  loadProfiles,
  loadSensorPack,
  matchGlob,
  planFromPaths,
  formatText,
  evidenceFromPlan,
} from '../harness/engine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const validatorPath = resolve(repoRoot, 'scripts/harness/check-profiles-consistency.mjs');

const profiles = loadProfiles(repoRoot);
const manifest = loadManifest(repoRoot);
const sensorPack = loadSensorPack(repoRoot);

function planFor(paths, options = {}) {
  return planFromPaths({ changedPaths: paths, profiles, manifest, sensorPack, options });
}

function runValidator({ root, manifestRel, sensorsRel, profilesRel }) {
  const args = [validatorPath, '--root', root];
  if (manifestRel) args.push('--manifest', manifestRel);
  if (sensorsRel) args.push('--sensors', sensorsRel);
  if (profilesRel) args.push('--profiles', profilesRel);
  args.push('--skills-dir', resolve(repoRoot, '.agents/skills'));
  return spawnSync('node', args, { encoding: 'utf8', timeout: 30_000 });
}

describe('matchGlob', () => {
  it('matches ** recursing and zero-length', () => {
    expect(matchGlob('packages/reader-core/**', 'packages/reader-core/src/epub-parser.ts')).toBe(
      true,
    );
    expect(matchGlob('packages/reader-core/**', 'packages/reader-core')).toBe(true);
    expect(matchGlob('packages/reader-core/**', 'packages/reader-core/package.json')).toBe(true);
  });
  it('rejects non-matching paths', () => {
    expect(matchGlob('packages/reader-core/**', 'packages/shared/src/epub-validator.ts')).toBe(
      false,
    );
    expect(matchGlob('apps/worker/**', 'apps/web/src/index.ts')).toBe(false);
  });
  it('matches single-segment * wildcards', () => {
    expect(matchGlob('scripts/seed-*.mjs', 'scripts/seed-demo-accounts.mjs')).toBe(true);
    expect(matchGlob('scripts/seed-*.mjs', 'scripts/lib/demo-sample.mjs')).toBe(false);
    expect(matchGlob('apps/web/src/**/*.tsx', 'apps/web/src/components/ReaderFooter.tsx')).toBe(
      true,
    );
  });
});

describe('sensor profile selection', () => {
  it('schema-only change selects worker + web + E2E consumers', () => {
    const plan = planFor(['packages/schema/src/dtos.ts']);
    const ids = plan.selection.profiles.map((p) => p.id);
    expect(ids).toEqual(['worker-api', 'pwa-offline', 'integration-e2e']);
    const sensorIds = plan.selection.sensors.map((s) => s.id);
    expect(sensorIds).toContain('typecheck');
    expect(sensorIds).toContain('lint');
    expect(sensorIds).toContain('test-unit');
    expect(sensorIds).toContain('bundle');
    expect(sensorIds).toContain('web-ui-tests');
    // Schema itself is not a profile; no reader-core or docs sensors.
    expect(sensorIds).not.toContain('skills');
    expect(sensorIds).not.toContain('a11y');
    expect(plan.selection.dependencies.some((d) => d.id === 'schema')).toBe(true);
  });

  it('reader-core change selects its consumers plus the core profile', () => {
    const plan = planFor(['packages/reader-core/src/epub-parser.ts']);
    const ids = plan.selection.profiles.map((p) => p.id);
    expect(ids).toEqual(['reader-core', 'worker-api', 'pwa-offline', 'integration-e2e']);
    const sensorIds = plan.selection.sensors.map((s) => s.id);
    expect(sensorIds).toContain('typecheck');
    // PWA consumer arrives via the reader-core dependency edge (pulls bundle);
    // the accessibility profile needs a web UI path, so a11y stays out.
    expect(sensorIds).toContain('bundle');
    expect(sensorIds).not.toContain('a11y');
  });

  it('docs change selects the docs sensor profile', () => {
    const plan = planFor(['agents-docs/LEARNINGS.md']);
    expect(plan.selection.profiles.map((p) => p.id)).toEqual(['docs-skills']);
    const sensorIds = plan.selection.sensors.map((s) => s.id);
    expect(sensorIds).toContain('skills');
    expect(sensorIds).toContain('agent-sync');
    expect(sensorIds).toContain('llms-drift');
    expect(sensorIds).not.toContain('typecheck');
    expect(sensorIds).not.toContain('a11y');
  });

  it('UI source change selects accessibility profile together with PWA', () => {
    const plan = planFor(['apps/web/src/features/reader/components/ReaderShell.tsx']);
    const ids = plan.selection.profiles.map((p) => p.id);
    expect(ids).toContain('pwa-offline');
    expect(ids).toContain('accessibility');
    const sensorIds = plan.selection.sensors.map((s) => s.id);
    expect(sensorIds).toContain('a11y');
    expect(sensorIds).toContain('viewport-ux');
  });

  it('matches literal bracket segments and nested routes without glob interpretation', () => {
    expect(matchGlob('functions/**', 'functions/api/[[path]].ts')).toBe(true);
    expect(matchGlob('apps/web/functions/**', 'apps/web/functions/api/[[path]].ts')).toBe(true);
    expect(matchGlob('functions/**', 'functions/api/v2/books/[[route]].ts')).toBe(true);
    expect(matchGlob('functions/api/[[path]].ts', 'functions/api/anything.ts')).toBe(false);
  });

  it('root Pages Functions entry point selects the worker-api profile', () => {
    const plan = planFor(['functions/api/[[path]].ts']);
    expect(plan.selection.profiles.map((p) => p.id)).toEqual(['worker-api']);
    const skillIds = plan.selection.skills.map((s) => s.id);
    expect(skillIds).toContain('cloudflare-worker-api');
    expect(skillIds).toContain('cloudflare-deployment');
    const sensorIds = plan.selection.sensors.map((s) => s.id);
    expect(sensorIds).toEqual(['typecheck', 'lint', 'test-unit', 'app-identity']);
    expect(plan.commands).toContainEqual(['pnpm', 'typecheck']);
    expect(plan.commands).toContainEqual(['pnpm', 'lint']);
    expect(plan.unmatched).toEqual([]);
  });

  it('web Functions entry point selects the same worker-api profile', () => {
    const plan = planFor(['apps/web/functions/api/[[path]].ts']);
    expect(plan.selection.profiles.map((p) => p.id)).toEqual(['worker-api']);
    expect(plan.selection.skills.map((s) => s.id)).toContain('cloudflare-worker-api');
    expect(plan.unmatched).toEqual([]);
  });

  it('nested Functions routes stay covered by the worker-api profile', () => {
    const plan = planFor(['functions/api/v2/books/[[route]].ts']);
    expect(plan.selection.profiles.map((p) => p.id)).toEqual(['worker-api']);
    expect(plan.unmatched).toEqual([]);
  });

  it('mixed README + Functions change dedupes commands across profiles', () => {
    const plan = planFor(['README.md', 'functions/api/[[path]].ts']);
    expect(plan.selection.profiles.map((p) => p.id)).toEqual(['worker-api', 'docs-skills']);
    const skillIds = plan.selection.skills.map((s) => s.id);
    // Scoped routing (issue #1618): a README change must not pull the
    // agents-md guide; only the Functions side selects skills.
    expect(skillIds).toContain('cloudflare-worker-api');
    expect(skillIds).not.toContain('agents-md');
    const cmdKeys = plan.commands.map((c) => JSON.stringify(c));
    expect(new Set(cmdKeys).size).toBe(cmdKeys.length);
    expect(cmdKeys.filter((k) => k === JSON.stringify(['pnpm', 'typecheck'])).length).toBe(1);
    expect(plan.unmatched).toEqual([]);
  });

  it('authoring/export paths select the authoring profile', () => {
    const plan = planFor([
      'scripts/seed-demo-accounts.mjs',
      'packages/reader-core/src/packager/annotation-export-render.ts',
    ]);
    expect(plan.selection.profiles.map((p) => p.id)).toContain('authoring-export');
    expect(plan.selection.skills.some((s) => s.id === 'dogfood')).toBe(true);
  });

  it('root Playwright config alone selects integration-e2e with the smoke command once (issue #1659)', () => {
    const plan = planFor(['playwright.config.ts']);
    expect(plan.selection.profiles.map((p) => p.id)).toEqual(['integration-e2e']);
    const skillIds = plan.selection.skills.map((s) => s.id);
    expect(skillIds).toContain('playwright-e2e');
    const sensorIds = plan.selection.sensors.map((s) => s.id);
    expect(sensorIds).toContain('typecheck');
    expect(sensorIds).toContain('test-unit');
    const checkIds = plan.selection.gateChecks.map((g) => g.id);
    expect(checkIds).toContain('smoke');
    const smokeCommands = plan.commands.filter(
      (c) => JSON.stringify(c) === JSON.stringify(['pnpm', 'test:e2e:smoke']),
    );
    expect(smokeCommands).toHaveLength(1);
    expect(plan.unmatched).toEqual([]);
  });

  it('a spec plus the root config still resolves one integration-e2e plan (issue #1659)', () => {
    const plan = planFor(['apps/tests/in-book-search.spec.ts', 'playwright.config.ts']);
    expect(plan.selection.profiles.map((p) => p.id)).toEqual(['integration-e2e']);
    const smokeCommands = plan.commands.filter(
      (c) => JSON.stringify(c) === JSON.stringify(['pnpm', 'test:e2e:smoke']),
    );
    expect(smokeCommands).toHaveLength(1);
    expect(plan.unmatched).toEqual([]);
  });

  it('docs-only changes never select integration-e2e (issue #1659 negative control)', () => {
    const plan = planFor(['agents-docs/LEARNINGS.md', 'docs/runbooks/deploy.md']);
    expect(plan.selection.profiles.map((p) => p.id)).not.toContain('integration-e2e');
    const skillIds = plan.selection.skills.map((s) => s.id);
    expect(skillIds).not.toContain('playwright-e2e');
  });
});

describe('unmatched path diagnostics', () => {
  it.each(['unmapped/check.py', 'unmapped/check.bats'])(
    'flags unmatched executable script path %s',
    (path) => {
      const plan = planFor([path]);
      expect(plan.unmatched).toEqual([{ path, executable: true }]);
      expect(formatText(plan)).toContain('UNMATCHED SOURCE PATH');
    },
  );

  it('flags an unmapped source path instead of returning a silent empty plan', () => {
    const plan = planFor(['apps/cli/main.ts']);
    expect(plan.selection.profiles).toEqual([]);
    expect(plan.selection.sensors).toEqual([]);
    expect(plan.commands).toEqual([]);
    expect(plan.unmatched).toEqual([{ path: 'apps/cli/main.ts', executable: true }]);
    const text = formatText(plan);
    expect(text).toContain('unmatched changed paths (1)');
    expect(text).toContain('UNMATCHED SOURCE PATH');
    expect(text).toContain('scripts/harness/profiles.json');
  });

  it('flags unmatched source paths even in mixed changes with a selected profile', () => {
    const plan = planFor(['agents-docs/LEARNINGS.md', 'apps/cli/main.ts']);
    expect(plan.selection.profiles.map((p) => p.id)).toEqual(['docs-skills']);
    expect(plan.unmatched).toEqual([{ path: 'apps/cli/main.ts', executable: true }]);
  });

  it('reports non-source paths as informational only', () => {
    const plan = planFor(['analysis/coverage-report.csv']);
    expect(plan.selection.profiles).toEqual([]);
    expect(plan.unmatched).toEqual([{ path: 'analysis/coverage-report.csv', executable: false }]);
    const text = formatText(plan);
    expect(text).toContain('informational');
    expect(text).not.toContain('UNMATCHED SOURCE PATH');
  });

  it('known docs-only paths are fully covered and never listed as unmatched', () => {
    const plan = planFor(['docs/runbooks/deploy.md']);
    expect(plan.selection.profiles.map((p) => p.id)).toEqual(['docs-skills']);
    expect(plan.unmatched).toEqual([]);
    expect(formatText(plan)).not.toContain('unmatched changed paths');
  });

  it('evidence snapshots include the unmatched list', () => {
    const plan = planFor(['apps/cli/main.ts']);
    const ev = evidenceFromPlan(plan, { root: repoRoot });
    expect(ev.unmatched).toEqual([{ path: 'apps/cli/main.ts', executable: true }]);
  });
});

describe('determinism and skip semantics', () => {
  it('produces identical plans regardless of input order', () => {
    const a = planFor([
      'apps/web/src/index.ts',
      'packages/schema/src/dtos.ts',
      'agents-docs/LEARNINGS.md',
    ]);
    const b = planFor([
      'agents-docs/LEARNINGS.md',
      'apps/web/src/index.ts',
      'packages/schema/src/dtos.ts',
    ]);

    expect(JSON.stringify(a.selection)).toBe(JSON.stringify(b.selection));
    expect(JSON.stringify(a.commands)).toBe(JSON.stringify(b.commands));
    expect(JSON.stringify(a.skipped)).toBe(JSON.stringify(b.skipped));
    expect(a.changedPaths).toEqual(b.changedPaths);
  });

  it('skips unselected sensors with a reason and never lists selected ones', () => {
    const plan = planFor(['agents-docs/LEARNINGS.md']);
    const sel = new Set(plan.selection.sensors.map((s) => s.id));
    expect(plan.skipped.length).toBeGreaterThan(0);
    for (const s of plan.skipped) {
      expect(sel.has(s.id)).toBe(false);
      expect(s.reason).toMatch(/no matching changed path/);
    }
    expect(plan.skipped.some((s) => s.id === 'a11y')).toBe(true);
    expect(plan.skipped.some((s) => s.id === 'console')).toBe(true);
  });

  it('skip list shrinks when the sensor is actually selected', () => {
    const plan = planFor(['apps/web/src/features/reader/components/ReaderShell.tsx']);
    expect(plan.skipped.some((s) => s.id === 'a11y')).toBe(false);
    expect(plan.selection.sensors.some((s) => s.id === 'a11y')).toBe(true);
  });
});

describe('verification level and disclaimer', () => {
  it('docs-only plan is fast feedback with an explicit disclaimer', () => {
    const plan = planFor(['agents-docs/LEARNINGS.md']);
    expect(plan.verificationLevel).toBe('fast');
    expect(plan.disclaimer).toMatch(/NOT full release verification/);
    expect(formatText(plan)).toContain('NOT full release verification');
  });

  it('browser/build sensors mark a plan as integration verification', () => {
    const plan = planFor(['packages/schema/src/dtos.ts']);
    expect(plan.verificationLevel).toBe('integration');
    expect(plan.disclaimer).toBeTruthy();
  });

  it('--release closes the gate gap and removes the disclaimer', () => {
    const plan = planFor(['packages/schema/src/dtos.ts'], { release: true });
    expect(plan.verificationLevel).toBe('release');
    expect(plan.disclaimer).toBeNull();
    expect(plan.selection.releaseGapChecks).toContain('gate-parity');
    const allChecks = new Set(manifest.local.checks);
    expect(plan.selection.releaseGapChecks.length).toBe(
      allChecks.size - plan.selection.gateChecks.length,
    );
  });
});

describe('consistency validator (drift guard)', () => {
  let tmp;
  beforeAll(() => {
    tmp = resolve(repoRoot, '.tmp-harness-consistency');
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    copyFileSync(resolve(repoRoot, 'scripts/harness/profiles.json'), resolve(tmp, 'profiles.json'));
    copyFileSync(resolve(repoRoot, 'do-harness.toml'), resolve(tmp, 'do-harness.toml'));
    copyFileSync(
      resolve(repoRoot, 'scripts/gate-manifest.json'),
      resolve(tmp, 'gate-manifest.json'),
    );
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  const run = (manifestRel) =>
    runValidator({
      root: tmp,
      manifestRel,
      sensorsRel: 'do-harness.toml',
      profilesRel: 'profiles.json',
    });

  it('passes on the current repo inputs', () => {
    const r = run('gate-manifest.json');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('consistent');
  });

  it('fails when a profile-referenced gate check is dropped from the manifest', () => {
    const m = JSON.parse(readFileSync(resolve(tmp, 'gate-manifest.json'), 'utf8'));
    m.local.checks = m.local.checks.filter((c) => c !== 'test:coverage');
    writeFileSync(resolve(tmp, 'manifest-missing-check.json'), JSON.stringify(m, null, 2));
    const r = run('manifest-missing-check.json');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('test:coverage');
    expect(r.stderr).toContain('not in gate-manifest.json');
  });

  it('fails when a profile-referenced sensor is dropped from the sensor pack', () => {
    const toml = readFileSync(resolve(tmp, 'do-harness.toml'), 'utf8').replace(
      /\[\[sensors\]\]\nname = "typecheck"\nargv = \["pnpm", "typecheck"\]\n/,
      '',
    );
    writeFileSync(resolve(tmp, 'sensors-missing-typecheck.toml'), toml);
    const r = runValidator({
      root: tmp,
      manifestRel: 'gate-manifest.json',
      sensorsRel: 'sensors-missing-typecheck.toml',
      profilesRel: 'profiles.json',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('typecheck');
    expect(r.stderr).toContain('do-harness.toml');
  });

  it('fails when a manifest check has no command resolver entry', () => {
    const m = JSON.parse(readFileSync(resolve(tmp, 'gate-manifest.json'), 'utf8'));
    m.local.checks.push('not-a-real-check');
    writeFileSync(resolve(tmp, 'manifest-orphan.json'), JSON.stringify(m, null, 2));
    const r = run('manifest-orphan.json');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('not-a-real-check');
  });
});

describe('end-to-end example issue task (evidence snapshot)', () => {
  it('plans and evidences a realistic multi-path issue', () => {
    const changed = [
      'packages/schema/src/dtos.ts',
      'packages/reader-core/src/epub-parser.ts',
      'apps/web/src/features/reader/components/ReaderShell.tsx',
    ];
    const plan = planFor(changed);

    // Expected workflow: core + schema consumers + web/accessibility.
    expect(plan.selection.profiles.map((p) => p.id)).toEqual([
      'reader-core',
      'worker-api',
      'pwa-offline',
      'accessibility',
      'integration-e2e',
    ]);
    const skillIds = plan.selection.skills.map((s) => s.id);
    expect(skillIds).toContain('epub-rendering-and-cfi');
    expect(skillIds).toContain('pwa-offline-sync');
    expect(skillIds).toContain('accessibility-auditor');

    const sensorIds = plan.selection.sensors.map((s) => s.id);
    expect(sensorIds).toContain('typecheck');
    expect(sensorIds).toContain('a11y');
    expect(sensorIds).toContain('bundle');

    // Commands derive from the sensor pack, not from profile data.
    expect(plan.commands).toContainEqual(['pnpm', 'typecheck']);
    expect(plan.commands).toContainEqual(['pnpm', 'lint']);
    expect(plan.commands).toContainEqual(['node', 'scripts/a11y-audit.mjs']);

    // Skipped must never include a selected sensor.
    const sel = new Set(sensorIds);
    for (const s of plan.skipped) expect(sel.has(s.id)).toBe(false);
    expect(plan.verificationLevel).toBe('integration');
    expect(plan.disclaimer).toBeTruthy();
    expect(plan.changedPaths).toEqual([...changed].sort());
  });

  it('CLI --json emits well-formed evidence', () => {
    const r = spawnSync(
      'node',
      ['scripts/harness/select.mjs', '--json', '--changed', 'packages/schema/src/dtos.ts'],
      { cwd: repoRoot, encoding: 'utf8', timeout: 30_000 },
    );
    expect(r.status).toBe(0);
    const ev = JSON.parse(r.stdout);
    expect(ev.kind).toBe('do-harness-select');
    expect(ev.version).toBe(1);
    expect(ev.changedPaths).toEqual(['packages/schema/src/dtos.ts']);
    expect(Array.isArray(ev.selection.sensors)).toBe(true);
    expect(Array.isArray(ev.skipped)).toBe(true);
    expect(ev.commands).toContainEqual(['pnpm', 'lint']);
    expect(ev.results).toEqual([]);
    expect(ev.artifacts).toEqual([]);
    expect(ev.env.node).toBe(process.version);
    expect(ev.verificationLevel).toBe('integration');
    expect(ev.disclaimer).toMatch(/NOT full release verification/);
  });

  it('CLI --run executes the planned commands serially and records results', () => {
    const runTmp = resolve(repoRoot, '.tmp-harness-run');
    rmSync(runTmp, { recursive: true, force: true });
    mkdirSync(runTmp, { recursive: true });
    writeFileSync(
      resolve(runTmp, 'profiles.json'),
      JSON.stringify({
        version: 1,
        profiles: [
          {
            id: 'solo',
            label: 'Solo',
            description: 'fixture profile',
            paths: ['a.txt'],
            sensors: ['hello'],
            gateChecks: [],
            skills: [],
          },
        ],
        dependencies: [],
      }),
    );
    writeFileSync(
      resolve(runTmp, 'manifest.json'),
      JSON.stringify({
        version: 1,
        local: { checks: [] },
        pr: { checks: [] },
        release: { checks: [] },
      }),
    );
    writeFileSync(
      resolve(runTmp, 'sensors.toml'),
      '[[sensors]]\nname = "hello"\nargv = ["node", "-e", "process.exit(0)"]\n',
    );
    const r = spawnSync(
      'node',
      [
        'scripts/harness/select.mjs',
        '--json',
        '--run',
        '--root',
        runTmp,
        '--profiles',
        'profiles.json',
        '--manifest',
        'manifest.json',
        '--sensors',
        'sensors.toml',
        '--changed',
        'a.txt',
      ],
      { cwd: repoRoot, encoding: 'utf8', timeout: 30_000 },
    );
    expect(r.status).toBe(0);
    const ev = JSON.parse(r.stdout);
    expect(ev.commands).toEqual([['node', '-e', 'process.exit(0)']]);
    expect(ev.results).toHaveLength(1);
    expect(ev.results[0].ok).toBe(true);
    expect(ev.results[0].exitCode).toBe(0);
    expect(typeof ev.results[0].durationMs).toBe('number');
    expect(ev.verificationLevel).toBe('fast');
    expect(ev.disclaimer).toMatch(/NOT full release verification/);
    rmSync(runTmp, { recursive: true, force: true });
  });
});

describe('scoped skill routing (issue #1618)', () => {
  const cases = [
    {
      name: 'AGENTS.md pulls agent policy and GOAP planning only',
      paths: ['AGENTS.md'],
      expect: ['agents-md', 'goap-agent'],
      absent: ['release-management', 'codacy', 'skill-creator', 'harness'],
    },
    {
      name: 'README pulls no long guides',
      paths: ['README.md'],
      expect: [],
      absent: ['agents-md', 'release-management', 'codacy', 'skill-creator', 'harness'],
    },
    {
      name: 'skill authoring pulls skill-creator',
      paths: ['.agents/skills/triz/SKILL.md'],
      expect: ['skill-creator'],
      absent: ['agents-md', 'release-management'],
    },
    {
      name: 'harness config pulls the harness guide',
      paths: ['do-harness.toml'],
      expect: ['harness'],
      absent: ['skill-creator', 'agents-md'],
    },
    {
      name: 'release workflow pulls release-management',
      paths: ['.github/workflows/release.yml'],
      expect: ['release-management'],
      absent: ['agents-md', 'codacy', 'skill-creator'],
    },
    {
      name: 'storage quota UI routes to offline-data-integrity',
      paths: ['apps/web/src/components/StorageQuota.tsx'],
      expect: ['offline-data-integrity'],
      absent: ['agents-md', 'release-management'],
    },
    {
      name: 'markdown notes import routes to offline-data-integrity',
      paths: ['apps/web/src/features/reader/hooks/useImportNotes.ts'],
      expect: ['offline-data-integrity'],
      absent: ['agents-md', 'skill-creator'],
    },
    {
      name: 'Codacy config routes the codacy guide (issue #1618 review follow-up)',
      paths: ['.codacy.yml'],
      expect: ['codacy'],
      absent: ['agents-md', 'release-management', 'skill-creator'],
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const plan = planFor(c.paths);
      const ids = plan.selection.skills.map((s) => s.id);
      for (const id of c.expect) expect(ids).toContain(id);
      for (const id of c.absent) expect(ids).not.toContain(id);
    });
  }

  it('mixed release/docs change unions rules and deduplicates skills', () => {
    const plan = planFor(['AGENTS.md', '.github/workflows/release.yml']);
    const ids = plan.selection.skills.map((s) => s.id);
    expect(ids).toContain('agents-md');
    expect(ids).toContain('release-management');
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('retains docs sensors and gate checks for a policy change', () => {
    const plan = planFor(['AGENTS.md']);
    const sensorIds = plan.selection.sensors.map((s) => s.id);
    expect(sensorIds).toContain('agent-sync');
    expect(sensorIds).toContain('release-automation');
    const checkIds = plan.selection.gateChecks.map((g) => g.id);
    expect(checkIds).toContain('llms-drift');
  });

  it('reports UTF-8 guide bytes per selected skill in evidence', () => {
    const plan = planFor(['AGENTS.md']);
    const ev = evidenceFromPlan(plan, { root: repoRoot, guideBytes: {}, guideBytesTotal: 0 });
    expect(ev).toHaveProperty('guideBytes');
    expect(ev).toHaveProperty('guideBytesTotal');
  });
});

describe('local skill reference validation (issue #1618)', () => {
  const checkerPath = resolve(repoRoot, 'scripts/harness/check-skill-references.mjs');

  it('passes on the current repo inputs', () => {
    const r = spawnSync('node', [checkerPath, '--root', repoRoot], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(r.status).toBe(0);
  });

  it('fails a broken reference naming source and target', () => {
    const tmp = resolve(__dirname, '.tmp-skill-refs');
    mkdirSync(resolve(tmp, '.agents/skills/goap-agent'), { recursive: true });
    writeFileSync(
      resolve(tmp, '.agents/skills/goap-agent/SKILL.md'),
      'See `.agents/skills/task-decomposition` for details.\n',
    );
    const r = spawnSync('node', [checkerPath, '--root', tmp], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('.agents/skills/goap-agent/SKILL.md');
    expect(r.stderr).toContain('.agents/skills/task-decomposition');
    rmSync(tmp, { recursive: true, force: true });
  });

  it('skips fenced examples', () => {
    const tmp = resolve(__dirname, '.tmp-skill-refs-ok');
    mkdirSync(resolve(tmp, '.agents/skills/sample'), { recursive: true });
    writeFileSync(
      resolve(tmp, '.agents/skills/sample/SKILL.md'),
      'Example only:\n\n```\nSee `.agents/skills/does-not-exist` in another repo.\n```\n',
    );
    const r = spawnSync('node', [checkerPath, '--root', tmp], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(r.status).toBe(0);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('flags the obsolete inline skills-catalog table even inside a fenced template (issue #1661)', () => {
    const tmp = resolve(__dirname, '.tmp-skill-refs-table');
    mkdirSync(resolve(tmp, '.agents/skills/agents-md'), { recursive: true });
    writeFileSync(
      resolve(tmp, '.agents/skills/agents-md/SKILL.md'),
      [
        '## Skills Reference Table',
        '',
        '```markdown',
        '## Skills Reference',
        '',
        '| Category | Skills |',
        '|----------|--------|',
        '| Frontend | reader-ui-ux, epub-rendering |',
        '| Quality | code-quality, anti-ai-slop |',
        '```',
        '',
      ].join('\n'),
    );
    const r = spawnSync('node', [checkerPath, '--root', tmp], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('.agents/skills/agents-md/SKILL.md');
    expect(r.stderr).toContain('epub-rendering');
    expect(r.stderr).toContain('anti-ai-slop');
    rmSync(tmp, { recursive: true, force: true });
  });

  it('allows the generated-catalog pointer, unrelated tables and resolvable skill names (issue #1661)', () => {
    const tmp = resolve(__dirname, '.tmp-skill-refs-pointer');
    mkdirSync(resolve(tmp, '.agents/skills/sample'), { recursive: true });
    mkdirSync(resolve(tmp, '.agents/skills/goap-agent'), { recursive: true });
    writeFileSync(resolve(tmp, '.agents/skills/goap-agent/SKILL.md'), '# GOAP\n');
    writeFileSync(
      resolve(tmp, '.agents/skills/sample/SKILL.md'),
      [
        '## Skills Reference',
        '',
        'The skill catalog is generated — never hand-edit it.',
        '',
        '- **Catalog:** `agents-docs/AVAILABLE_SKILLS.md`',
        '- **Discover:** `ls .agents/skills/`',
        '',
        '## Rationalizations',
        '',
        '| Rationalization | Reality |',
        '|-----------------|---------|',
        '| "Tables are fine." | The catalog is generated. |',
        '',
        '| Category | Example | Detection |',
        '|----------|---------|-----------|',
        '| API Removed | `oldFunc()` removed | Import errors |',
        '',
        '| Category | Skills |',
        '|----------|--------|',
        '| Planning | goap-agent |',
        '',
      ].join('\n'),
    );
    const r = spawnSync('node', [checkerPath, '--root', tmp], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(r.status).toBe(0);
    rmSync(tmp, { recursive: true, force: true });
  });
});

describe('git-derived path resolution (issue #1647)', () => {
  const base = resolve(repoRoot, '.tmp-harness-gitpaths');
  const configDir = resolve(base, 'config');
  const binDir = resolve(base, 'bin');

  const PROFILES = {
    version: 1,
    profiles: [
      {
        id: 'pkgprof',
        label: 'Pkg',
        description: 'pkg side',
        paths: ['pkg/**'],
        sensors: ['s1'],
        gateChecks: [],
        skills: [],
      },
      {
        id: 'webprof',
        label: 'Web',
        description: 'web side',
        paths: ['web/**'],
        sensors: ['s2'],
        gateChecks: [],
        skills: [],
      },
    ],
    dependencies: [],
  };
  const MANIFEST = {
    version: 1,
    local: { checks: [] },
    pr: { checks: [] },
    release: { checks: [] },
  };
  const SENSORS =
    '[[sensors]]\nname = "s1"\nargv = ["true"]\n\n[[sensors]]\nname = "s2"\nargv = ["true"]\n';

  function git(cwd, ...args) {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  }

  function initRepo(name) {
    const repo = resolve(base, name);
    rmSync(repo, { recursive: true, force: true });
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.email', 'fixture@example.com');
    git(repo, 'config', 'user.name', 'fixture');
    return repo;
  }

  function writeRepoFile(repo, name, content) {
    const full = resolve(repo, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }

  function runSelect(repo, extraArgs = [], env = process.env) {
    return spawnSync(
      'node',
      [
        resolve(repoRoot, 'scripts/harness/select.mjs'),
        '--json',
        '--root',
        repo,
        '--profiles',
        resolve(configDir, 'profiles.json'),
        '--manifest',
        resolve(configDir, 'manifest.json'),
        '--sensors',
        resolve(configDir, 'sensors.toml'),
        ...extraArgs,
      ],
      { encoding: 'utf8', timeout: 60_000, env },
    );
  }

  beforeAll(() => {
    rmSync(base, { recursive: true, force: true });
    mkdirSync(configDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(resolve(configDir, 'profiles.json'), JSON.stringify(PROFILES));
    writeFileSync(resolve(configDir, 'manifest.json'), JSON.stringify(MANIFEST));
    writeFileSync(resolve(configDir, 'sensors.toml'), SENSORS);
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('automatic selection keeps spaces, unicode, arrows and both rename sides', () => {
    const repo = initRepo('paths');
    writeRepoFile(repo, 'pkg/old.ts', 'export {};\n');
    writeRepoFile(repo, 'pkg/keep.txt', 'keep\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');

    // Rename across profile boundaries (pkg/** -> web/**), staged.
    mkdirSync(resolve(repo, 'web'), { recursive: true });
    git(repo, 'mv', 'pkg/old.ts', 'web/new file ö.ts');
    // Modification of a tracked file.
    appendFileSync(resolve(repo, 'pkg/keep.txt'), 'more\n');
    // Untracked files whose names break line/arrow-based parsing.
    writeRepoFile(repo, 'pkg/note -> draft.md', 'x');
    writeRepoFile(repo, 'web/über space.txt', 'y');

    const auto = runSelect(repo);
    expect(auto.status).toBe(0);
    const evAuto = JSON.parse(auto.stdout);
    expect(evAuto.changedPaths).toEqual(
      expect.arrayContaining([
        'pkg/old.ts', // rename source retained
        'web/new file ö.ts',
        'pkg/note -> draft.md', // literal arrow survives intact
        'web/über space.txt',
        'pkg/keep.txt',
      ]),
    );
    expect(evAuto.changedPaths).not.toContain('draft.md');
    expect(evAuto.changedPaths).not.toContain('"web/new \\303\\266 file.ts"');
    expect(evAuto.changedPaths).toHaveLength(5);
    const profileIds = evAuto.selection.profiles.map((p) => p.id);
    expect(profileIds).toContain('pkgprof');
    expect(profileIds).toContain('webprof');

    // Repeated explicit --changed flags (one per path) must select the same.
    const explicit = runSelect(
      repo,
      evAuto.changedPaths.flatMap((p) => ['--changed', p]),
    );
    expect(explicit.status).toBe(0);
    const evExplicit = JSON.parse(explicit.stdout);
    expect(evExplicit.changedPaths).toEqual(evAuto.changedPaths);
    expect(JSON.stringify(evExplicit.selection)).toBe(JSON.stringify(evAuto.selection));
    expect(JSON.stringify(evExplicit.commands)).toBe(JSON.stringify(evAuto.commands));
  });

  it.skipIf(process.platform === 'win32')(
    'parses newline-bearing file names on systems that support them',
    () => {
      const repo = initRepo('newline');
      writeRepoFile(repo, 'pkg/base.txt', 'b\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-qm', 'base');
      writeRepoFile(repo, 'pkg/we\nird.txt', 'x');

      const r = runSelect(repo);
      expect(r.status).toBe(0);
      const ev = JSON.parse(r.stdout);
      expect(ev.changedPaths).toContain('pkg/we\nird.txt');
    },
  );

  it('--diff retains both sides of a committed rename', () => {
    const repo = initRepo('diffrename');
    writeRepoFile(repo, 'pkg/old.ts', 'x');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
    mkdirSync(resolve(repo, 'web'), { recursive: true });
    git(repo, 'mv', 'pkg/old.ts', 'web/renamed.ts');
    git(repo, 'commit', '-qm', 'move');
    const baseSha = git(repo, 'rev-parse', 'HEAD~1');

    const r = runSelect(repo, ['--diff', baseSha, 'HEAD']);
    expect(r.status).toBe(0);
    const ev = JSON.parse(r.stdout);
    expect(ev.changedPaths).toEqual(['pkg/old.ts', 'web/renamed.ts']);
    const ids = ev.selection.profiles.map((p) => p.id);
    expect(ids).toContain('pkgprof');
    expect(ids).toContain('webprof');
  });

  it('fails closed with exit 2 when the status probe errors despite a valid committed diff', () => {
    rmSync(resolve(base, 'probe'), { recursive: true, force: true });
    const repo = resolve(base, 'probe');
    mkdirSync(repo, { recursive: true });
    // No real git repo needed: the shim intercepts every git invocation.
    const shim = resolve(binDir, 'git');
    writeFileSync(
      shim,
      [
        '#!/bin/sh',
        'if [ "$1" = "rev-parse" ]; then echo deadbeefdeadbeef; exit 0; fi',
        'if [ "$1" = "diff" ]; then printf \'M\\0pkg/committed.txt\\0\'; exit 0; fi',
        'if [ "$1" = "status" ]; then echo "git: status exploded" >&2; exit 128; fi',
        'exit 1',
        '',
      ].join('\n'),
    );
    chmodSync(shim, 0o755);

    const r = runSelect(repo, [], {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('git status');
    expect(r.stderr).toContain('failed');
    // No complete evidence may be produced from a partial path set.
    expect(r.stdout).not.toContain('"kind"');
  });

  it('keeps --changed-file stdin behavior: one path per line', () => {
    const repo = initRepo('changed-file');
    writeRepoFile(repo, 'pkg/a.txt', 'a\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');

    const r = spawnSync(
      'node',
      [
        resolve(repoRoot, 'scripts/harness/select.mjs'),
        '--json',
        '--root',
        repo,
        '--profiles',
        resolve(configDir, 'profiles.json'),
        '--manifest',
        resolve(configDir, 'manifest.json'),
        '--sensors',
        resolve(configDir, 'sensors.toml'),
        '--changed-file',
        '-',
      ],
      { encoding: 'utf8', timeout: 60_000, input: 'pkg/a.txt\npkg/a.txt\n' },
    );
    expect(r.status).toBe(0);
    const ev = JSON.parse(r.stdout);
    expect(ev.changedPaths).toEqual(['pkg/a.txt']);
    expect(ev.selection.profiles.map((p) => p.id)).toEqual(['pkgprof']);
  });
});
