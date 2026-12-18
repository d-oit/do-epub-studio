#!/usr/bin/env node
/**
 * do-harness selection CLI (issue #1492). Canonical agent execution path:
 * inspect issue/plan -> select skills (task intent + changed paths) -> run
 * affected sensors -> escalate -> evidence.
 *
 * Usage:
 *   node scripts/harness/select.mjs --changed packages/schema/src/dtos.ts
 *   git diff --name-only origin/main...HEAD | node scripts/harness/select.mjs --changed-file - --json
 *   node scripts/harness/select.mjs --diff origin/main HEAD --explain
 *   node scripts/harness/select.mjs --changed apps/web/src/ReaderFooter.tsx --release --json
 *   node scripts/harness/select.mjs --changed scripts/foo.mjs --run --json
 *
 * Exit codes: 0 ok; 1 verification/plan errors; 2 usage/git errors.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evidenceFromPlan,
  formatText,
  loadManifest,
  loadProfiles,
  loadSensorPack,
  parseSensorPack,
  planFromPaths,
} from './engine.mjs';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');

function usage() {
  return `do-harness select — plan sensors/skills/commands for changed paths

Usage:
  node scripts/harness/select.mjs [options] [-- path...]

Options:
  --changed <path>      A changed path (repeatable; or pass as positional after --)
  --changed-file <file> Read changed paths from a file (one per line); "-" = stdin
  --diff <base> <head>  Changed paths from \`git diff --name-status -z\` (renames contribute both paths)
  --explain | --dry-run  Print the plan as text without running anything (default)
  --json                Emit machine-readable evidence JSON to stdout
  --run                 Execute the planned commands serially and record results
  --release             Close the release gate gap: add any missing manifest local.checks
  --level <fast|integration|release>  Override verification level
  --profiles <file>     Override profiles data file
  --manifest <file>     Override gate manifest file
  --sensors <file>      Override do-harness.toml sensor pack
  --root <dir>          Workspace root override
  -h, --help            Show this help

Default (no paths): \`git diff --name-only origin/main...HEAD\` (falls back to HEAD).`;
}

function fail(msg, code = 2) {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
}

/**
 * Changed paths from `git diff --name-status -z` in `cwd`.
 *
 * NUL-delimited output is load-bearing (issue #1647): the default quoted
 * output mangles non-ASCII paths ("f\303\266.txt") and cannot represent
 * paths containing newlines at all. `--name-status` instead of `--name-only`
 * makes rename records explicit so both sides are retained: a move can cross
 * profile boundaries, and the source path still selects the profile whose
 * sensors must re-run.
 */
function gitDiff(base, head, cwd) {
  const args = ['diff', '--name-status', '-z'];
  if (base !== null) {
    args.push(base, head);
  } else {
    args.push('HEAD');
  }
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30_000 });
  if (r.error || r.status !== 0) {
    const reason = (r.stderr || r.error?.message || '').trim() || String(r.status);
    fail(`git ${args.join(' ')} failed: ${reason}`);
  }
  return parseDiffNameStatus(r.stdout ?? '');
}

/** Parse `git diff --name-status -z` output into changed paths. */
function parseDiffNameStatus(stdout) {
  const tokens = stdout.split('\0');
  const paths = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i];
    if (status === '') continue;
    const from = tokens[i + 1];
    if (from === undefined) break;
    paths.push(from);
    if (status.startsWith('R') || status.startsWith('C')) {
      // Rename/copy record: two NUL-terminated path fields, source first.
      const target = tokens[i + 2];
      if (target) {
        paths.push(target);
        i += 1;
      }
      i += 1;
    } else {
      i += 1;
    }
  }
  return paths;
}

/**
 * Parse `git status --porcelain -z` output into working-tree paths.
 * Records are `XY <path>` NUL; renames/copies append the other side as a
 * second NUL-terminated field — to-path first, then the original, the
 * opposite order of `git diff`. Both sides are retained so a cross-profile
 * move selects the skills of both the source and the destination profile.
 */
function parseStatusPorcelain(raw) {
  const tokens = raw.split('\0');
  const paths = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const record = tokens[i];
    if (record.length < 4) continue; // trailing NUL or a malformed record
    const x = record[0];
    const y = record[1];
    paths.push(record.slice(3));
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const other = tokens[i + 1];
      if (other) {
        paths.push(other);
        i += 1;
      }
    }
  }
  return paths;
}

function readChangedFile(file) {
  const text = file === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(ROOT, file), 'utf8');
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

function getGitHead(cwd) {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd,
    encoding: 'utf8',
    timeout: 10_000,
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

function parseArgs(argv) {
  const opts = { changed: [], diff: null, extra: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    switch (a) {
      case '--changed':
        i += 1;
        opts.changed.push(argv[i]);
        break;
      case '--changed-file':
        i += 1;
        opts.changed.push(...readChangedFile(argv[i]));
        break;
      case '--diff':
        opts.diff = [argv[i + 1], argv[i + 2]];
        i += 2;
        break;
      case '--explain':
      case '--dry-run':
        opts.explain = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--run':
        opts.run = true;
        break;
      case '--release':
        opts.release = true;
        break;
      case '--level':
        i += 1;
        opts.level = argv[i];
        break;
      case '--profiles':
        i += 1;
        opts.profiles = argv[i];
        break;
      case '--manifest':
        i += 1;
        opts.manifest = argv[i];
        break;
      case '--sensors':
        i += 1;
        opts.sensors = argv[i];
        break;
      case '--root':
        i += 1;
        opts.root = argv[i];
        break;
      case '--':
        opts.extra.push(...argv.slice(i + 1));
        i = argv.length;
        break;
      case '-h':
      case '--help':
        console.log(usage());
        process.exit(0);
        break;
      default:
        if (a.startsWith('-')) fail(`unknown option: ${a}\n\n${usage()}`);
        opts.extra.push(a);
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = resolve(ROOT, opts.root ?? '.');
  const profilesFile = opts.profiles ? resolve(root, opts.profiles) : null;
  const manifestFile = opts.manifest ? resolve(root, opts.manifest) : null;
  const sensorsFile = opts.sensors ? resolve(root, opts.sensors) : null;

  const profiles = profilesFile
    ? JSON.parse(readFileSync(profilesFile, 'utf8'))
    : loadProfiles(root);
  const manifest = manifestFile
    ? JSON.parse(readFileSync(manifestFile, 'utf8'))
    : loadManifest(root);
  const sensorPack = sensorsFile
    ? parseSensorPack(readFileSync(sensorsFile, 'utf8'))
    : loadSensorPack(root);

  let changed = opts.changed;
  if (changed.length === 0 && opts.diff) changed = gitDiff(opts.diff[0], opts.diff[1], root);
  if (changed.length === 0 && !opts.diff) {
    const base = spawnSync(
      'git',
      ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 10_000,
      },
    );
    const committed =
      base.status === 0 ? gitDiff('origin/main', 'HEAD', root) : gitDiff(null, null, root);
    // Union with working-tree paths (modified, renamed and untracked) so a
    // pre-commit dirty tree still selects sensors when HEAD has no commits
    // beyond main. Renames contribute both sides, and a failing status probe
    // is a hard error (exit 2): silently treating it as an empty tree would
    // let the committed diff mask the lost untracked paths, producing a plan
    // that looks complete while it is not (issue #1647).
    const status = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (status.error || status.status !== 0) {
      const reason = (status.stderr || status.error?.message || '').trim() || String(status.status);
      fail(
        `git status failed in ${root}: ${reason}. Automatic selection cannot ` +
          'know which working-tree paths changed; pass explicit paths via ' +
          '--changed / --changed-file instead.',
      );
    }
    changed = [...new Set([...committed, ...parseStatusPorcelain(status.stdout ?? '')])];
  }
  if (changed.length === 0)
    fail('no changed paths provided (use --changed, --changed-file, --diff, or a dirty git tree)');

  let plan;
  try {
    plan = planFromPaths({ changedPaths: changed, profiles, manifest, sensorPack, options: opts });
  } catch (err) {
    fail(err.message, 1);
  }

  // Selected guide bytes, measured once per guide (the skill list is already
  // a deduplicated union). Missing SKILL.md files report null and are caught
  // by validate-skills.sh, not here.
  const guideBytes = {};
  let guideBytesTotal = 0;
  for (const skill of plan.selection.skills) {
    try {
      const bytes = statSync(resolve(root, '.agents/skills', skill.id, 'SKILL.md')).size;
      guideBytes[skill.id] = bytes;
      guideBytesTotal += bytes;
    } catch {
      guideBytes[skill.id] = null;
    }
  }

  let results = [];
  if (opts.run) {
    for (const cmd of plan.commands) {
      const t0 = Date.now();
      const r = spawnSync(cmd[0], cmd.slice(1), {
        cwd: root,
        encoding: 'utf8',
        timeout: 30 * 60 * 1000,
      });
      results.push({
        command: cmd,
        exitCode: r.status,
        ok: r.status === 0,
        durationMs: Date.now() - t0,
        stderrTail: (r.stderr || '').split('\n').slice(-5).join('\n'),
      });
    }
    const failed = results.filter((r) => !r.ok).length;
    if (failed > 0) process.exitCode = 1;
  }

  const evidence = evidenceFromPlan(plan, {
    root,
    results,
    gitHead: getGitHead(root),
    guideBytes,
    guideBytesTotal,
  });

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatText(plan)}\n`);
    if (Object.keys(guideBytes).length > 0) {
      process.stdout.write('\nselected guide bytes (UTF-8 SKILL.md sizes):\n');
      for (const skill of plan.selection.skills) {
        const bytes = guideBytes[skill.id];
        process.stdout.write(`  ${skill.id}: ${bytes === null ? 'missing SKILL.md' : bytes}\n`);
      }
      process.stdout.write(`  total: ${guideBytesTotal}\n`);
    }
    if (opts.run) {
      process.stdout.write('\nresults:\n');
      for (const r of results) {
        process.stdout.write(
          `  [${r.ok ? 'PASS' : 'FAIL'}] ${r.command.join(' ')} (${r.exitCode}, ${r.durationMs}ms)\n`,
        );
        if (r.stderrTail)
          process.stdout.write(`      ${r.stderrTail.split('\n').join('\n      ')}\n`);
      }
    }
  }
}

main();
