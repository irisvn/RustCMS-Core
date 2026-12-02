#!/bin/sh
# Prints the URL of a CI run that ran every gating job on FINGERPRINT
# (scripts/ci-fingerprint.sh) and passed them: such a run uploads the artifact
# `ci-passed-<fingerprint>` (ci.yml, job `passed`). Exits 1 when there is none.
#
# An artifact's name is not trusted: a run counts only when it is a CI run of
# this repository (never a fork), its job `passed` succeeded, and the commit
# it ran on has that very
# fingerprint, so the workflow that wrote the record is the one of the code it
# vouches for. Needs GH_TOKEN (actions: read), GITHUB_REPOSITORY and a clone
# of the repository that can fetch the run's commit.
#
#   sh scripts/ci-passed.sh FINGERPRINT
set -eu

fp=${1:?usage: ci-passed.sh FINGERPRINT}
case $fp in *[!0-9a-f]* | "") echo "ci-passed: not a fingerprint: $fp" >&2; exit 2 ;; esac
here=$(dirname "$0")

runs=$(gh api --paginate "repos/$GITHUB_REPOSITORY/actions/artifacts?name=ci-passed-$fp&per_page=100" \
  --jq '.artifacts[] | select(.expired | not) | .workflow_run
        | select(.repository_id == .head_repository_id) | "\(.id) \(.head_sha)"')
printf '%s\n' "$runs" | while read -r id sha; do
  [ -n "$id" ] || continue
  url=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$id" \
    --jq 'select(.path == ".github/workflows/ci.yml" and .head_sha == "'"$sha"'") | .html_url')
  [ -n "$url" ] || continue
  # The job `passed` itself succeeded (an artifact can be uploaded by any step).
  ok=$(gh api --paginate "repos/$GITHUB_REPOSITORY/actions/runs/$id/jobs?per_page=100" \
    --jq '.jobs[] | select(.name == "passed" and .conclusion == "success") | .id')
  [ -n "$ok" ] || continue
  git cat-file -e "$sha^{commit}" 2>/dev/null || git fetch -q --depth 1 origin "$sha" 2>/dev/null || continue
  [ "$(sh "$here/ci-fingerprint.sh" "$sha")" = "$fp" ] || continue
  echo "$url"
  exit 3
done || { [ $? = 3 ] && exit 0; }
exit 1
