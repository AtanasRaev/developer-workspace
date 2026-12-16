#!/usr/bin/env bash
set -euo pipefail
umask 077
body="$(mktemp "${RUNNER_TEMP}/production-smoke.XXXXXX")"
trap 'rm -f -- "${body}"' EXIT

request() {
  local path="$1" expected="$2" status=""
  for attempt in 1 2 3 4 5 6; do
    status="$(curl --silent --max-time 30 --output "${body}" --write-out '%{http_code}' "${PRODUCTION_ORIGIN}${path}")" || status=000
    if [[ "${status}" == "${expected}" ]]; then return; fi
    if [[ "${attempt}" != 6 ]]; then sleep 10; fi
  done
  echo "::error::Production ${path} returned ${status}, expected ${expected}."
  return 1
}

request /api/v1/health 200
jq -e '.data.status == "ok"' "${body}" > /dev/null 2>&1 || { echo '::error::Invalid production health response.'; exit 1; }
request /api/v1/ready 200
jq -e '.data.status == "ready"' "${body}" > /dev/null 2>&1 || { echo '::error::Invalid production readiness response.'; exit 1; }
request /sign-in 200
grep -qF 'Sign in · Developer Workspace' "${body}" || { echo '::error::The production sign-in page is missing.'; exit 1; }
request /api/v1/workspaces 401
jq -e '.error.code == "UNAUTHENTICATED" and (has("data") | not)' "${body}" > /dev/null 2>&1 || { echo '::error::Invalid production authentication response.'; exit 1; }
echo 'Production smoke checks passed.'
