#!/bin/sh
# Prints the URL of a CI run that ran every code job on FINGERPRINT
# (scripts/ci-fingerprint.sh) and passed them: such a run uploads the artifact
# `ci-passed-<fingerprint>` (ci.yml, job `passed`). Exits 1 when there is none.
# Runs of pull requests from forks never count. Needs GH_TOKEN (actions: read)
# and GITHUB_REPOSITORY.
#
#   sh scripts/ci-passed.sh FINGERPRINT
set -eu

fp=${1:?usage: ci-passed.sh FINGERPRINT}
case $fp in *[!0-9a-f]* | "") echo "ci-passed: not a fingerprint: $fp" >&2; exit 2 ;; esac

runs=$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=ci-passed-$fp&per_page=100" \
  --jq '.artifacts[] | select(.expired | not) | .workflow_run
        | select(.repository_id == .head_repository_id) | .id')
for id in $runs; do
  url=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$id" \
    --jq 'select(.path == ".github/workflows/ci.yml") | .html_url')
  if [ -n "$url" ]; then echo "$url"; exit 0; fi
done
exit 1
