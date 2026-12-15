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

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const skillsDir = resolve(opts.root, SKILLS_DIR);
  if (!existsSync(skillsDir)) {
    if (opts.json) process.stdout.write(`${JSON.stringify({ ok: true, errors: [] }, null, 2)}\n`);
    process.exit(0);
  }

  const errors = [];
  for (const file of listMarkdownFiles(skillsDir)) {
    const text = withoutFences(readFileSync(file, 'utf8'));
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
