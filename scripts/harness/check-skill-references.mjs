#!/usr/bin/env node
/**
 * Validates local `.agents/skills/...` references inside skill markdown files
 * (issue #1618). A reference to a skill or file that does not exist fails with
 * both the source file and the target path.
 *
 * Handling:
 * - fenced code blocks (``` ... ```) are examples and are skipped;
 * - external references (http/https, other trees) are out of scope;
 * - archived plans (plans/**) are documentation history, never validated.
 *
 * A second, narrower rule (issue #1661) rejects inline skill-catalog tables:
 * a markdown table with a "Skills" header cell lists bare skill names that
 * drift out of sync with `.agents/skills/` — the generated catalog
 * (`agents-docs/AVAILABLE_SKILLS.md`) is canonical, so guides must point at
 * it instead of embedding a table. Every listed name must resolve to
 * `.agents/skills/<name>/SKILL.md`. Unrelated tables (no "Skills" header
 * cell) are ignored. Unlike path references, this rule scans fenced example
 * blocks too: the hazard is templates agents copy verbatim.
 *
 * Zero dependencies. Usage:
 *   node scripts/harness/check-skill-references.mjs [--root <dir>] [--json]
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const SKILLS_DIR = '.agents/skills';
// The lookbehind keeps matches out of external URLs: a path like
// `https://host/x/.agents/skills/y` is always preceded by `/` (or `:`), while
// local references start at a boundary (start of line, whitespace, quotes,
// parentheses or backticks). Relative `../` parents are not valid here —
// references are resolved against the repository root.
const REF_RE = /(?<![\w:/\\.-])\.agents\/skills\/[A-Za-z0-9_./-]+/g;

function parseArgs(argv) {
  const opts = { root: DEFAULT_ROOT, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root') {
      i += 1;
      opts.root = resolve(argv[i]);
    } else if (argv[i] === '--json') {
      opts.json = true;
    }
  }
  return opts;
}

/** Strip fenced code blocks so example paths are never validated. */
function withoutFences(text) {
  let inFence = false;
  return text
    .split('\n')
    .map((line) => {
      if (line.trimStart().startsWith('```')) {
        inFence = !inFence;
        return '';
      }
      return inFence ? '' : line;
    })
    .join('\n');
}

function listMarkdownFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listMarkdownFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

/** Skill ids are lowercase kebab-case; anything else in a cell is prose. */
const SKILL_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Split a markdown table row into trimmed cells, or null when not a row. */
function splitTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  return trimmed
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/**
 * Issue #1661: find inline skill-catalog tables and verify every listed name.
 * Scans the raw text (fences included) because the hazard is example
 * templates that agents copy into guides verbatim.
 */
function skillTableErrors(root, file, text) {
  const errors = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length - 1; i += 1) {
    const header = splitTableRow(lines[i]);
    if (!header) continue;
    const skillsCol = header.findIndex((c) => c.toLowerCase() === 'skills');
    if (skillsCol < 0) continue;
    const separator = splitTableRow(lines[i + 1]);
    if (!separator || !isSeparatorRow(separator)) continue;
    for (let j = i + 2; j < lines.length; j += 1) {
      const row = splitTableRow(lines[j]);
      if (!row) break;
      for (const token of (row[skillsCol] ?? '').split(',')) {
        const name = token.trim().replace(/[`*]/g, '');
        if (!name || !SKILL_ID_RE.test(name)) continue;
        if (!existsSync(resolve(root, SKILLS_DIR, name, 'SKILL.md'))) {
          errors.push({
            source: relative(root, file).split(sep).join('/'),
            target: name,
            message: `inline skills table lists unknown skill "${name}"; point at the generated catalog (agents-docs/AVAILABLE_SKILLS.md) instead`,
          });
        }
      }
    }
  }
  return errors;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const skillsDir = resolve(opts.root, SKILLS_DIR);
  if (!existsSync(skillsDir)) {
    if (opts.json) process.stdout.write(`${JSON.stringify({ ok: true, errors: [] }, null, 2)}\n`);
    process.exit(0);
  }

  const errors = [];
  for (const file of listMarkdownFiles(skillsDir)) {
    const raw = readFileSync(file, 'utf8');
    const text = withoutFences(raw);
    for (const match of text.matchAll(REF_RE)) {
      const ref = match[0].replace(/[.,)]+$/, '');
      const target = resolve(opts.root, ref);
      let exists = false;
      try {
        exists = statSync(target).isFile() || statSync(target).isDirectory();
      } catch {
        exists = existsSync(target);
      }
      if (!exists) {
        errors.push({
          source: relative(opts.root, file).split(sep).join('/'),
          target: ref,
          message: `broken local skill reference: ${ref}`,
        });
      }
    }
    errors.push(...skillTableErrors(opts.root, file, raw));
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ ok: errors.length === 0, errors }, null, 2)}\n`);
  } else if (errors.length === 0) {
    process.stdout.write('✓ All local .agents/skills references resolve.\n');
  } else {
    for (const e of errors) {
      process.stderr.write(`✗ ${e.source}: ${e.message}\n`);
    }
  }
  process.exit(errors.length === 0 ? 0 : 1);
}

main();
