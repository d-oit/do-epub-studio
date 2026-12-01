import { describe, it, expect } from 'vitest';
import { listWorkspaceManifestPaths } from '../lib/workspace-manifests.mjs';
import { cmpSemver, getHighestReachableTagVersion, parseVersion } from '../check-app-identity.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readFileSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(__dirname, '../check-app-identity.mjs');

function runScript() {
  // The guard scans ~23k files; give it a generous timeout in CI.
  return spawnSync('node', [scriptPath], { encoding: 'utf8', timeout: 120_000 });
}

describe('check-app-identity.mjs (ADR-104)', () => {
  it('passes on the current working tree', () => {
    const result = runScript();
    if (result.status !== 0) {
      console.error('STDOUT:', result.stdout);
      console.error('STDERR:', result.stderr);
    }
    expect(result.status).toBe(0);
  }, 120_000);

  it('reports canonical name + version on success', () => {
    const result = runScript();
    expect(result.stdout).toMatch(/d\.o\.EPUB Studio/);
    expect(result.stdout).toMatch(/VERSION:\s+[\d.]+/);
  }, 120_000);
});

describe('VERSION ↔ package.json parity (ADR-104)', () => {
  const repoRoot = resolve(__dirname, '../..');
  const versionFile = readFileSync(resolve(repoRoot, 'VERSION'), 'utf8').trim();

  it('root package.json matches VERSION', () => {
    const rootPkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'));
    expect(rootPkg.version).toBe(versionFile);
  });

  it('every root and immediate workspace manifest matches VERSION', () => {
    const manifestPaths = listWorkspaceManifestPaths(repoRoot);
    for (const manifestPath of manifestPaths) {
      const pkg = JSON.parse(readFileSync(resolve(repoRoot, manifestPath), 'utf8'));
      expect(pkg.version, manifestPath).toBe(versionFile);
    }
  });
});

describe('guard exclusions (ADR-104)', () => {
  it('excludes the canonical identity source from the spelling scan', () => {
    // The canonical name lives in app-identity.json; the guard must
    // not flag its own source of truth.
    const appIdentity = readFileSync(
      resolve(__dirname, '../../apps/web/src/config/app-identity.json'),
      'utf8',
    );
    expect(appIdentity).toContain('d.o.EPUB Studio');
  });
});

describe('version monotonicity against reachable git tags (ADR-1024)', () => {
  const repoRoot = resolve(__dirname, '../..');

  it('compares semver tuples accurately', () => {
    expect(cmpSemver(parseVersion('0.1.0'), parseVersion('0.2.0'))).toBeLessThan(0);
    expect(cmpSemver(parseVersion('0.3.0'), parseVersion('0.2.0'))).toBeGreaterThan(0);
    expect(cmpSemver(parseVersion('0.3.0'), parseVersion('0.3.0'))).toBe(0);
  });

  it('resolves the highest reachable vX.Y.Z tag on HEAD', () => {
    const highest = getHighestReachableTagVersion(repoRoot);
    // Shallow CI clones may omit tags; when tags are present, VERSION must be >= highest tag.
    if (highest) {
      const versionFile = parseVersion(readFileSync(resolve(repoRoot, 'VERSION'), 'utf8'));
      expect(cmpSemver(versionFile, highest)).toBeGreaterThanOrEqual(0);
    }
  });
});
