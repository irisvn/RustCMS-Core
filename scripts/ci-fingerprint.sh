#!/bin/sh
# The code a CI run tests, as one hash: every tracked file of a commit except
# the guide and the private docs (prose and screenshots no test reads) and the
# top-level Markdown files. Two commits with the same fingerprint pass or fail
# CI alike, so a successful full run counts for both (ci.yml skips the run,
# release.yml accepts it; docs/core/guides/releasing.md).
#
#   sh scripts/ci-fingerprint.sh [COMMIT]   (default HEAD)
#
# Files under docs/ that code reads stay in: the generated command reference
# (checked by the `generated` job) and the error codes page (read by a test).
# A new test that reads a file under docs/ adds it here.
set -eu

tree=$(git ls-tree -r --full-tree "${1:-HEAD}")
printf '%s\n' "$tree" | awk -F '\t' '
  $2 == "docs/guide/src/reference/cli.md" || $2 == "docs/guide/src/reference/error-codes.md" { print; next }
  $2 ~ /^docs\// || $2 ~ /^[^\/]+\.md$/ { next }
  { print }
' | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-64
