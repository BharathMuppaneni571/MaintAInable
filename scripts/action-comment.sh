#!/usr/bin/env bash
# Posts the verdicts on pull request $PR, or updates the comment posted
# last time, so each pull request has one MaintAInable comment.
set -euo pipefail

body_file="$1"
marker="<!-- maintainable-changes -->"
repo="${GITHUB_REPOSITORY:?}"

existing="$(gh api --paginate "repos/$repo/issues/$PR/comments" \
  --jq ".[] | select(.body | startswith(\"$marker\")) | .id" | head -n1)"
if [ -n "$existing" ]; then
  gh api --silent -X PATCH "repos/$repo/issues/comments/$existing" -F "body=@$body_file"
else
  gh api --silent -X POST "repos/$repo/issues/$PR/comments" -F "body=@$body_file"
fi
