#!/usr/bin/env bash
# Runs inside the MaintAInable GitHub Action: compares the checkout with
# $BASE and writes the verdicts as Markdown and as step outputs.
set -euo pipefail

out="${RUNNER_TEMP:-/tmp}"
# A shallow checkout has no merge base to compare with; fetch what's missing.
if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
  git fetch --quiet --no-tags --unshallow origin || true
fi
git fetch --quiet --no-tags origin "$BASE" || true
ref="origin/$BASE"
git rev-parse --verify --quiet "$ref" >/dev/null || ref="$BASE"

maintainable changes . --base "$ref" --progress none --json "$out/maintainable.json" --markdown "$out/maintainable.md" >/dev/null
cat "$out/maintainable.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

count() { grep -o "\"$1\":[0-9]*" "$out/maintainable.json" | head -n1 | cut -d: -f2; }
echo "refactor=$(count refactor)" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "review=$(count review)" >> "${GITHUB_OUTPUT:-/dev/null}"
