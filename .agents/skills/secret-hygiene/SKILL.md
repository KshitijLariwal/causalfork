---
name: secret-hygiene
description: >-
  Verifies that no real API keys, tokens, private keys, or non-placeholder
  environment values exist in tracked or staged files. Run before every commit,
  PR, or sprint close.
---

# Secret Hygiene Verification

Use this skill before every commit, after updating environment templates, and before closing any sprint.

## Steps

1. Run the repository secret scanner from the workspace root:
   ```bash
   bash scripts/check-secrets.sh
   ```
2. Confirm the script exits `0` with a pass message. If it exits `1`, inspect only the reported file paths and line numbers (the scanner intentionally omits matched secret values).
3. Verify `.env.example` contains only `REPLACE_WITH_...` placeholder values:
   ```bash
   grep -vE '^\s*(#|$)|=REPLACE_WITH_' .env.example
   ```
   This command must return no lines.
4. Confirm secret files are ignored by Git and untracked:
   ```bash
   git status --short -- .env .env.local .dev.vars
   ```
   No real `.env` or `.dev.vars` file may appear in Git status.
5. Check `wrangler.jsonc` (once created) to ensure no key name is duplicated across `vars` and encrypted `secrets`.

## If a Secret Leak Is Detected

1. Remove the value from the file immediately and replace it with a `REPLACE_WITH_...` placeholder or environment lookup.
2. Rotate/revoke the exposed credential at the provider dashboard immediately—removing it from HEAD alone does not revoke a leaked key.
3. Re-run `bash scripts/check-secrets.sh` and verify exit code `0`.

## Security Rules for Probe Scripts & Logs

- Never print API keys, bearer tokens, or `Authorization` headers to stdout, stderr, or committed reports.
- Keep local credentials exclusively in `.dev.vars` (gitignored).
