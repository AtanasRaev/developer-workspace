#!/usr/bin/env bash
# Runs the pinned Vercel CLI (VERCEL_CLI, for example vercel@65.16.0) for the deploy workflow.
#
# Actions logs of a public repository are public. The Vercel CLI prints lines such as
# "Inspect: https://vercel.com/<team>/<project>/..." and deployment URLs that contain the team
# scope. Thus this script does not show the CLI output when the command succeeds. When the
# command fails, it shows the output with the Vercel URLs, team IDs and project IDs replaced.
#
# Usage: vercel-cli.sh <label> <vercel arguments...>
# The standard output of the CLI goes to the file in VERCEL_STDOUT (default: discarded).
set -euo pipefail

label="$1"
shift
log="$(mktemp "${RUNNER_TEMP:-/tmp}/vercel-cli-XXXXXX")"
trap 'rm -f "${log}"' EXIT

redact() {
  sed -E \
    -e 's#https?://([A-Za-z0-9-]+\.)*vercel\.com/[^[:space:]"'"'"')]*#https://vercel.com/<redacted>#g' \
    -e 's#([A-Za-z0-9-]+\.)+vercel\.app#<redacted>.vercel.app#g' \
    -e 's#(team|prj|dpl)_[A-Za-z0-9]+#\1_<redacted>#g'
}

status=0
pnpm dlx "${VERCEL_CLI:?VERCEL_CLI is not set}" "$@" > "${VERCEL_STDOUT:-/dev/null}" 2> "${log}" || status=$?
if [ "${status}" -eq 0 ]; then
  echo "${label}: done."
  exit 0
fi
if [ "${VERCEL_PRIVATE_LOGS:-0}" = 1 ]; then
  echo "::error::${label} failed (exit code ${status}). Check the production project configuration and token."
  exit "${status}"
fi
echo "::error::${label} failed (exit code ${status}). The output below has Vercel URLs and IDs removed."
redact < "${log}"
exit "${status}"
