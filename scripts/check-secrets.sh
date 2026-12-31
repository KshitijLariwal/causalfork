#!/usr/bin/env bash
set -euo pipefail

# Scans tracked and staged git files (excluding .git/ and node_modules/)
# for common secret patterns and non-placeholder values in .env.example.
# Never prints matched secret values.

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$REPO_ROOT"

PRIVATE_KEY_PATTERN='-----BE''GIN .* PRIVATE KEY-----'
SECRET_REGEX="(AIza[0-9A-Za-z_-]{35}|sk-or-v1-[0-9a-f]{32,}|gsk_[0-9A-Za-z]{32,}|ghp_[0-9A-Za-z]{36}|${PRIVATE_KEY_PATTERN})"

found=0
scanned=0

# Collect unique tracked and staged file paths, excluding .git/ and node_modules/.
mapfile -d '' files < <(
  {
    git ls-files -z 2>/dev/null || true
    git diff --cached --name-only --diff-filter=ACM -z 2>/dev/null || true
  } | sort -zu
)

for file in "${files[@]}"; do
  [ -z "$file" ] && continue
  case "$file" in
    .git/*|node_modules/*|*/node_modules/*) continue ;;
  esac
  [ -f "$file" ] || continue
  scanned=$((scanned + 1))

  if line_nums="$(grep -En --binary-files=without-match -e "$SECRET_REGEX" -- "$file" 2>/dev/null | cut -d: -f1)"; then
    if [ -n "$line_nums" ]; then
      while IFS= read -r ln; do
        [ -z "$ln" ] && continue
        echo "SECRET_FOUND: ${file}:${ln} (matched secret pattern; value redacted)" >&2
        found=1
      done <<< "$line_nums"
    fi
  fi
done

# Always verify .env.example stays strictly placeholder-only.
if [ -f ".env.example" ]; then
  lineno=0
  while IFS= read -r line || [ -n "$line" ]; do
    lineno=$((lineno + 1))
    # Skip blank lines and comments
    if [[ "$line" =~ ^[[:space:]]*(#|$) ]]; then
      continue
    fi
    if [[ "$line" =~ ^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*=(.*)$ ]]; then
      val="${BASH_REMATCH[1]}"
      # Strip optional surrounding single or double quotes for validation
      val="${val#\"}"
      val="${val%\"}"
      val="${val#\'}"
      val="${val%\'}"
      if [ -z "$val" ] || [[ ! "$val" =~ ^REPLACE_WITH_[A-Z0-9_]+$ ]]; then
        echo "NON_PLACEHOLDER_ENV_EXAMPLE: .env.example:${lineno} (value redacted)" >&2
        found=1
      fi
    fi
  done < ".env.example"
fi

if [ "$found" -ne 0 ]; then
  echo "FAIL: Secret hygiene check failed." >&2
  exit 1
fi

echo "PASS: Secret hygiene check clean (${scanned} tracked/staged file(s) scanned; .env.example verified placeholder-only)."
exit 0
