#!/usr/bin/env bash
set -euo pipefail

# Docker Hub, Distribution and containerd use different forms of the same HTTP errors.
registry_unavailable() {
  if grep -Eiq 'digest mismatch|checksum|verification failed|failed to verify|layers from manifest don.t match' <<<"$1"; then
    return 1
  fi
  [[ $2 == 124 || $1 == *"timeout: sending signal KILL"* ]] && return 0
  grep -Eiq 'toomanyrequests|too many requests|pull rate limit|rate limit exceeded|data limit exceeded
(HTTP(/[0-9.]+)? |status( code)?:? |unexpected status from .*: )(408|429|5[0-9]{2})([[:space:]]|$)
(^|: )(408|429|5[0-9]{2})($| .*fetching manifest)
internal server error|bad gateway|service unavailable|gateway timeout
(^|[ :])timeout( |$)|Client\.Timeout exceeded|deadline exceeded|timed out
connection (refused|reset by peer)|network is unreachable|no route to host|no such host|server misbehaving|temporary failure in name resolution
(https?://|request|download).*: (unexpected )?EOF$' <<<"$1"
}

pull_image() {
  local pin=$1 kind=$2 registry image output code
  if [[ ! $pin =~ ^public\.ecr\.aws/docker/library/$kind:[0-9][0-9a-z.-]*@sha256:[0-9a-f]{64}$ ]]; then
    echo "Expected one pinned $kind image." >&2
    return 1
  fi
  for registry in docker.io/library public.ecr.aws/docker/library; do
    image="$registry/${pin##*/}"
    echo "Pulling $image" >&2
    if output=$(LC_ALL=C timeout --verbose --kill-after=5 180 docker pull --quiet "$image" 2>&1); then
      if ! timeout -s KILL 10 docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image" |
        grep -Eq "@${pin##*@}$"; then
        echo "Digest mismatch for $image" >&2
        return 1
      fi
      echo "Using $image" >&2
      echo "$image"
      return 0
    else
      code=$?
    fi
    echo "Pull failed for $image (exit $code): $output" >&2
    registry_unavailable "$output" "$code" || return 1
  done
  echo "Both registries failed for ${pin##*/}" >&2
  return 1
}

node_pin() {
  awk -v arg="$1" -v stage="$2" '
    toupper($1) == "ARG" && index($2, arg "=") == 1 {
      if (NF != 2) exit 1
      pins++; print substr($2, length(arg)+2)
    }
    toupper($1) == "FROM" && tolower($4) == stage {
      if (NF != 4 || $2 != "${" arg "}" || $3 != "AS") exit 1
      stages++
    }
    END { if (pins != 1 || stages != 1) exit 1 }
  ' apps/web/Dockerfile
}

startup_logs() {
  timeout -s KILL 5 docker inspect --format 'PostgreSQL exit code: {{.State.ExitCode}}' "$1" >&2 || true
  timeout -s KILL 5 docker logs --tail 20 "$1" >&2 || true
}

wait_for_postgres() {
  while true; do
    state=$(timeout -s KILL 5 docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' devws-test) || return 1
    case "$state" in
      "running healthy") return 0 ;;
      "running starting") sleep 2 ;;
      *) echo "PostgreSQL failed to start ($state)." >&2; return 1 ;;
    esac
  done
}

[[ $1 == postgres || $1 == compose ]] || exit 2
postgres_pin=$(awk '$1 == "image:" { if (NF != 2) exit 1; count++; print $2 } END { if (count != 1) exit 1 }' compose.yaml)
postgres=$(pull_image "$postgres_pin" postgres)
case "$1" in
  postgres)
    cidfile="$(mktemp -d "$RUNNER_TEMP/postgres.XXXXXXXX")/cid"
    docker run --cidfile "$cidfile" --detach --pull=never --name devws-test --publish 127.0.0.1:5432:5432 \
      --env POSTGRES_USER=devws_test_owner --env POSTGRES_PASSWORD \
      --env POSTGRES_DB=devws_test \
      --health-cmd "pg_isready -h 127.0.0.1 -U devws_test_owner -d devws_test" \
      --health-interval 5s --health-timeout 5s --health-retries 20 "$postgres" || {
      code=$?
      echo "docker run failed (exit $code)." >&2
      if [[ -s $cidfile ]]; then startup_logs "$(<"$cidfile")"; fi
      exit "$code"
    }
    export -f wait_for_postgres
    timeout 120 bash -c wait_for_postgres || {
      if [[ $? == 124 ]]; then echo "Timed out after 120 seconds waiting for PostgreSQL." >&2; fi
      startup_logs devws-test
      exit 1
    }
    ;;
  compose)
    build_pin=$(node_pin NODE_BUILD_IMAGE dependencies)
    web_pin=$(node_pin NODE_WEB_IMAGE web)
    build=$(pull_image "$build_pin" node)
    web=$(pull_image "$web_pin" node)
    cat > "$RUNNER_TEMP/images.yaml" <<YAML
services:
  postgres:
    image: $postgres
    pull_policy: never
  migrate:
    build:
      args:
        NODE_BUILD_IMAGE: $build
  web:
    build:
      args:
        NODE_BUILD_IMAGE: $build
        NODE_WEB_IMAGE: $web
YAML
    echo "COMPOSE_FILE=compose.yaml:$RUNNER_TEMP/images.yaml" >> "$GITHUB_ENV"
    ;;
esac
