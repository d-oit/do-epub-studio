#!/usr/bin/env bash
# Validate GitHub Actions workflow syntax.
# Checks YAML validity, SHA pinning, and allowed versions.
# Also runs actionlint and zizmor for security scanning.
# Exit 0 = valid, Exit 2 = errors found.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 1

# Source shared libs
# shellcheck source=scripts/lib/colors.sh
source "$REPO_ROOT/scripts/lib/colors.sh"
# shellcheck source=scripts/validate-shas.sh
source "$REPO_ROOT/scripts/validate-shas.sh"

FAILED=0

# Ensure local bin directory is in PATH
mkdir -p "$HOME/.local/bin"
export PATH="$HOME/.local/bin:$PATH"

# Get Python's user base binary directory and add to PATH
USER_BASE=$(python3 -m site --user-base 2>/dev/null || python3 -c "import site; print(site.getuserbase())" 2>/dev/null || echo "$HOME/.local")
if [ -n "$USER_BASE" ]; then
  export PATH="$USER_BASE/bin:$PATH"
fi

readonly ACTIONLINT_VERSION="1.7.12"
readonly ZIZMOR_VERSION="1.26.1"

verify_sha256() {
  local file="$1"
  local expected="$2"
  local actual=""
  if command -v sha256sum &> /dev/null; then
    actual=$(sha256sum "$file" | awk '{print $1}')
  elif command -v shasum &> /dev/null; then
    actual=$(shasum -a 256 "$file" | awk '{print $1}')
  else
    printf '%s✗ Neither sha256sum nor shasum found — refusing unverified download%s\n' "${RED}" "${NC}" >&2
    return 1
  fi
  if [ "$actual" != "$expected" ]; then
    printf '%s✗ Checksum mismatch for %s (expected %s, got %s)%s\n' "${RED}" "$file" "$expected" "$actual" "${NC}" >&2
    return 1
  fi
  return 0
}

# Require the repository-pinned actionlint version even when the runner or
# developer machine already has an older system/Homebrew binary installed.
actionlint_version_matches() {
  local installed_version
  command -v actionlint >/dev/null 2>&1 || return 1
  installed_version="$(actionlint -version 2>/dev/null | head -n 1 | tr -d '\r')" || return 1
  [[ "$installed_version" == "$ACTIONLINT_VERSION" || "$installed_version" == "v$ACTIONLINT_VERSION" ]]
}

# Install actionlint when missing or stale (pinned version + SHA-256 verified).
if ! actionlint_version_matches; then
  OS=$(uname -s | tr '[:upper:]' '[:lower:]')
  ARCH=$(uname -m)
  case "$ARCH" in
    x86_64) ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
  esac

  EXPECTED_SHA256=""
  case "${OS}_${ARCH}" in
    linux_amd64) EXPECTED_SHA256="8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8" ;;
    linux_arm64) EXPECTED_SHA256="325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6" ;;
    darwin_amd64) EXPECTED_SHA256="5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644" ;;
    darwin_arm64) EXPECTED_SHA256="aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f" ;;
  esac

  if [ -n "$EXPECTED_SHA256" ]; then
    printf '%sInstalling actionlint v%s (SHA-256 verified)...%s\n' "${BLUE}" "$ACTIONLINT_VERSION" "${NC}"
    URL="https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_${OS}_${ARCH}.tar.gz"
    TMP_ARCHIVE=$(mktemp "${TMPDIR:-/tmp}/actionlint.XXXXXX.tar.gz")
    # Retry transient release-download failures (issue #1003), verifying
    # SHA-256 before extraction (issue #1538).
    for _ in 1 2 3; do
      if curl -fsSL --retry 3 --retry-delay 2 --retry-all-errors -o "$TMP_ARCHIVE" "$URL" \
        && verify_sha256 "$TMP_ARCHIVE" "$EXPECTED_SHA256" \
        && tar xzf "$TMP_ARCHIVE" -C "$HOME/.local/bin" actionlint 2>/dev/null; then
        break
      fi
      sleep 2
    done
    rm -f "$TMP_ARCHIVE"
  fi
fi

# Install pinned zizmor if not present (matches ci.yml)
if ! command -v zizmor &> /dev/null; then
  ZIZMOR_SPEC="zizmor==${ZIZMOR_VERSION}"
  printf '%sInstalling %s...%s\n' "${BLUE}" "$ZIZMOR_SPEC" "${NC}"
  python3 -m pip install --user --quiet "$ZIZMOR_SPEC" 2>/dev/null || \
  python3 -m pip install --user --quiet --break-system-packages "$ZIZMOR_SPEC" 2>/dev/null || \
  python3 -m pip install --quiet "$ZIZMOR_SPEC" 2>/dev/null || \
  python3 -m pip install --quiet --break-system-packages "$ZIZMOR_SPEC" 2>/dev/null || \
  pip install --user --quiet "$ZIZMOR_SPEC" 2>/dev/null || \
  pip install --quiet --break-system-packages "$ZIZMOR_SPEC" 2>/dev/null || true
fi

# Verify required tools are available after installation attempts
if ! command -v actionlint &> /dev/null; then
  printf '%s✗ actionlint is required but not available — cannot validate workflows%s\n' "${RED}" "${NC}"
  exit 2
fi

if ! command -v zizmor &> /dev/null; then
  printf '%s✗ zizmor is required but not available — cannot scan for security issues%s\n' "${RED}" "${NC}"
  exit 2
fi

if ! actionlint_version_matches; then
  printf '%s✗ actionlint %s is required but the resolved binary is %s%s\\n' "${RED}" "$ACTIONLINT_VERSION" "$(actionlint -version 2>&1 | head -1 || echo unavailable)" "${NC}" >&2
  exit 2
fi

# Find all workflow files
mapfile -t WORKFLOW_FILES < <(find .github/workflows -name "*.yml" -o -name "*.yaml" 2>/dev/null || true)

if [ ${#WORKFLOW_FILES[@]} -eq 0 ]; then
    printf '%s✓ No workflow files found — skipping validation%s\n' "${GREEN}" "${NC}"
    exit 0
fi

printf '%sValidating %d workflow file(s)...%s\n' "${BLUE}" "${#WORKFLOW_FILES[@]}" "${NC}"

# Check for YAML validator
YAML_VALIDATOR=""
if command -v yamllint &> /dev/null; then
    YAML_VALIDATOR="yamllint"
elif command -v node &> /dev/null && node -e "require('js-yaml')" &> /dev/null; then
    YAML_VALIDATOR="node-js-yaml"
elif command -v python3 &> /dev/null && python3 -c "import yaml" &> /dev/null; then
    YAML_VALIDATOR="python3"
fi

# Check for actionlint
ACTIONLINT=""
if command -v actionlint &> /dev/null; then
    ACTIONLINT="actionlint"
    # Ensure the resolved binary is executable. pip/curl installs into
    # $HOME/.local/bin can intermittently drop the exec bit, causing
    # "Permission denied" mid-run (see issue #439).
    chmod u+x "$(command -v actionlint)" 2>/dev/null || true
fi

# Check for zizmor
ZIZMOR=""
if command -v zizmor &> /dev/null; then
    ZIZMOR="zizmor"
    # Guard against intermittent "Permission denied" on the pip-installed
    # zizmor launcher by guaranteeing the exec bit before use (issue #439).
    chmod u+x "$(command -v zizmor)" 2>/dev/null || true
fi

for file in "${WORKFLOW_FILES[@]}"; do
    printf '%sChecking: %s%s\n' "${BLUE}" "$file" "${NC}"
    FILE_FAILED=0

    # 1. Check YAML syntax
    if [ "$YAML_VALIDATOR" == "yamllint" ]; then
        # Disabled rules, each for a stated reason:
        #  - truthy: 'on:' is a YAML 1.1 boolean, not a mistake.
        #  - line-length / document-start: cosmetic; ADR-247 pins long `uses:` lines.
        #  - comments: requires TWO spaces before an inline `#`. Prettier's YAML
        #    printer always emits exactly one, so on a formatted repo this rule
        #    warns on all 74 `uses: <action>@<sha> # vX.Y.Z` version comments
        #    across 14 workflows, and quality_gate.sh's zero-warning policy then
        #    fails the build. The two tools cannot both be satisfied — verified
        #    that prettier rewrites a two-space comment back to one — so the
        #    rule is off here and prettier owns YAML formatting. Spelling and
        #    structural checks stay on.
        if ! yamllint -d "{extends: default, rules: {line-length: disable, document-start: disable, truthy: disable, comments: disable}}" "$file"; then
            printf '%s  ✗ YAML syntax errors (yamllint): %s%s\n' "${RED}" "$file" "${NC}"
            FILE_FAILED=1
        fi
    elif [ "$YAML_VALIDATOR" == "node-js-yaml" ]; then
        if ! FILE="$file" node -e "const yaml = require('js-yaml'); const fs = require('fs'); try { yaml.load(fs.readFileSync(process.env.FILE, 'utf8')); } catch (e) { console.error(e.message); process.exit(1); }" ; then
            printf '%s  ✗ Invalid YAML syntax (js-yaml): %s%s\n' "${RED}" "$file" "${NC}"
            FILE_FAILED=1
        fi
    elif [ "$YAML_VALIDATOR" == "python3" ]; then
        if ! FILE="$file" python3 -c "import yaml, os; yaml.safe_load(open(os.environ['FILE']))" 2>/dev/null; then
            printf '%s  ✗ Invalid YAML syntax (PyYAML): %s%s\n' "${RED}" "$file" "${NC}"
            FILE_FAILED=1
        fi
    else
        printf '%s  ✗ No YAML validator found — required for workflow validation%s\n' "${RED}" "${NC}"
        FILE_FAILED=1
    fi

    # 1.1 Check with actionlint
    if [ "$ACTIONLINT" == "actionlint" ]; then
        if ! actionlint "$file"; then
            printf '%s  ✗ actionlint failures: %s%s\n' "${RED}" "$file" "${NC}"
            FILE_FAILED=1
        fi
    else
        printf '%s  ✗ actionlint not available — required for workflow validation%s\n' "${RED}" "${NC}"
        FILE_FAILED=1
    fi

    # 1.2 Check with zizmor (only fail on medium severity and above)
    if [ "$ZIZMOR" == "zizmor" ]; then
        if ! zizmor --config "${REPO_ROOT}/.zizmor.yml" --min-severity medium "$file"; then
            printf '%s  ✗ zizmor failures: %s%s\n' "${RED}" "$file" "${NC}"
            FILE_FAILED=1
        fi
    else
        printf '%s  ✗ zizmor not available — required for workflow security scanning%s\n' "${RED}" "${NC}"
        FILE_FAILED=1
    fi

    # 2. Check for required top-level keys
    if ! grep -q "^on:" "$file" && ! grep -q "^on:$" "$file"; then
        printf '%s  ✗ Missing "on:" trigger%s\n' "${RED}" "${NC}"
        FILE_FAILED=1
    fi

    if ! grep -q "^jobs:" "$file"; then
        printf '%s  ✗ Missing "jobs:" key%s\n' "${RED}" "${NC}"
        FILE_FAILED=1
    fi

    # 3. Check for potentially missing permissions
    if ! grep -q "permissions:" "$file"; then
        printf '%s  ⚠ Missing explicit permissions (non-blocking)%s\n' "${YELLOW}" "${NC}"
    fi

    # 4. Check for SHA pinning and allowed versions
    while IFS=: read -r line_num line; do
        # Extract the 'uses:' value
        uses_val=$(echo "$line" | sed -n 's/.*uses:\s*\(.*\)/\1/p' | sed 's/\s*#.*//' | xargs)

        # Skip local actions
        if [[ "$uses_val" == ./* ]] || [[ "$uses_val" == "./"* ]]; then
            continue
        fi

        # Check if it has a SHA (40 hex chars)
        if [[ ! "$uses_val" =~ @[a-f0-9]{40} ]]; then
            printf '%s  ✗ Action not pinned to SHA at line %s: %s%s\n' "${RED}" "$line_num" "$uses_val" "${NC}"
            FILE_FAILED=1
        else
            # Check if SHA is allowed
            action_with_sha=$(echo "$uses_val" | cut -d' ' -f1)
            if ! is_allowed_sha "$action_with_sha"; then
                printf '%s  ✗ Disallowed or unverified SHA at line %s: %s%s\n' "${RED}" "$line_num" "$action_with_sha" "${NC}"
                FILE_FAILED=1
            fi
        fi
    done < <(grep -nE "^[[:space:]]*-?[[:space:]]*uses:" "$file" || true)

    if [ $FILE_FAILED -eq 0 ]; then
        printf '%s  ✓ %s passed validation%s\n' "${GREEN}" "$file" "${NC}"
    else
        FAILED=1
    fi
done

echo ""

if [ $FAILED -ne 0 ]; then
    printf '%s✗ Workflow validation FAILED%s\n' "${RED}" "${NC}"
    exit 2
fi

printf '%s✓ All %d workflow(s) validated successfully%s\n' "${GREEN}" "${#WORKFLOW_FILES[@]}" "${NC}"
exit 0
