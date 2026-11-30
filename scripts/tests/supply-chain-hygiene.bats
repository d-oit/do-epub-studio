#!/usr/bin/env bats

# Supply-chain & workflow hygiene invariants (issue #1538 / HRN-02).

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
}

@test ".pre-commit-config.yaml pins every remote hook rev to a 40-char commit SHA" {
  run node -e '
    const fs = require("node:fs");
    const yaml = require("js-yaml");
    const cfg = yaml.load(fs.readFileSync(process.argv[1], "utf8"));
    const bad = [];
    for (const repo of cfg.repos || []) {
      if (repo.repo === "local") continue;
      if (!/^[a-f0-9]{40}$/.test(String(repo.rev || ""))) {
        bad.push(`${repo.repo}: rev=${repo.rev}`);
      }
    }
    if (bad.length > 0) {
      console.error("Mutable pre-commit revs:", bad.join(", "));
      process.exit(1);
    }
  ' "$REPO_ROOT/.pre-commit-config.yaml"
  [ "$status" -eq 0 ]
}

@test "validate-workflows.sh verifies actionlint SHA-256 and pins zizmor version" {
  run grep -n "verify_sha256" "$REPO_ROOT/scripts/validate-workflows.sh"
  [ "$status" -eq 0 ]

  run grep -n 'ZIZMOR_SPEC="zizmor==\${ZIZMOR_VERSION}"' "$REPO_ROOT/scripts/validate-workflows.sh"
  [ "$status" -eq 0 ]

  # Must not contain unpinned `pip install ... zizmor` without version pin
  run grep -nE 'pip install[^#]*[[:space:]]zizmor([[:space:]]|$)' "$REPO_ROOT/scripts/validate-workflows.sh"
  [ "$status" -ne 0 ]
}

@test "every GitHub workflow defines top-level concurrency and explicit permissions" {
  run node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const yaml = require("js-yaml");
    const dir = path.join(process.argv[1], ".github", "workflows");
    const missing = [];
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".yml"))) {
      const doc = yaml.load(fs.readFileSync(path.join(dir, file), "utf8"));
      if (!doc || !doc.concurrency) missing.push(`${file}: missing concurrency`);
      if (!doc || doc.permissions === undefined) missing.push(`${file}: missing top-level permissions`);
    }
    if (missing.length > 0) {
      console.error(missing.join("\n"));
      process.exit(1);
    }
  ' "$REPO_ROOT"
  [ "$status" -eq 0 ]
}

@test "ci.yml lint job uses least-privilege contents: read permission" {
  run node -e '
    const fs = require("node:fs");
    const yaml = require("js-yaml");
    const doc = yaml.load(fs.readFileSync(process.argv[1], "utf8"));
    const perms = doc.jobs?.lint?.permissions || {};
    if (perms.contents !== "read") {
      console.error("Expected ci.yml lint permissions.contents=read, got:", JSON.stringify(perms));
      process.exit(1);
    }
  ' "$REPO_ROOT/.github/workflows/ci.yml"
  [ "$status" -eq 0 ]
}
