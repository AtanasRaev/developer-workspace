#!/usr/bin/env bash
set -euo pipefail

# Read the pins from the self-hosting files. Only the registry prefix can change.
pull_image() {
  local pin=$1 registry image digest output
  if [[ ! $pin =~ ^public\.ecr\.aws/docker/library/(node|postgres):[0-9][0-9a-z.-]*@(sha256:[0-9a-f]{64})$ ]]; then
    echo "Expected a pinned Node.js or PostgreSQL image." >&2
    return 1
  fi
  digest=${BASH_REMATCH[2]}
  for registry in docker.io/library public.ecr.aws/docker/library; do
    image="$registry/${pin##*/}"
    echo "Pulling $image" >&2
    if output=$(timeout 180 docker pull --quiet "$image" 2>&1); then
      if ! docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image" |
        grep -Eq "@$digest$"; then
        echo "Digest mismatch for $image" >&2
        return 1
      fi
      echo "Using $image" >&2
      echo "$image"
      return 0
    fi
    echo "Pull failed for $image: $output" >&2
    if grep -Eiq 'digest|checksum|verification failed' <<<"$output"; then
      return 1
    fi
  done
  echo "Both registries failed for ${pin##*/}" >&2
  return 1
}

postgres=$(pull_image "$(awk '$1 == "image:" {print $2}' compose.yaml)")
case "$1" in
  postgres)
    docker run --detach --pull=never --name devws-test --publish 127.0.0.1:5432:5432 \
      --env POSTGRES_USER=devws_test_owner --env POSTGRES_PASSWORD \
      --env POSTGRES_DB=devws_test \
      --health-cmd "pg_isready -U devws_test_owner -d devws_test" \
      --health-interval 5s --health-timeout 5s --health-retries 20 "$postgres"
    for ((attempt = 1; attempt <= 60; attempt++)); do
      status=$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' devws-test)
      case "$status" in
        "running healthy") exit 0 ;;
        "running starting") sleep 2 ;;
        *) echo "PostgreSQL failed to start ($status)." >&2; exit 1 ;;
      esac
    done
    echo "Timed out after 120 seconds waiting for PostgreSQL to become healthy." >&2
    exit 1
    ;;
  compose)
    # Use the same files for every build, startup and cleanup step in this job.
    build=$(pull_image "$(awk '$1 == "FROM" && $4 == "dependencies" {print $2}' apps/web/Dockerfile)")
    web=$(pull_image "$(awk '$1 == "FROM" && $4 == "web" {print $2}' apps/web/Dockerfile)")
    # Bake needs the Dockerfile inside the checkout. The build context excludes .github.
    file=$(mktemp .github/Dockerfile.XXXXXXXX)
    sed -E "s|^FROM [^ ]+ AS dependencies$|FROM $build AS dependencies|; s|^FROM [^ ]+ AS web$|FROM $web AS web|" \
      apps/web/Dockerfile > "$file"
    cat > "$RUNNER_TEMP/images.yaml" <<YAML
services:
  postgres:
    image: $postgres
    pull_policy: never
  migrate:
    build:
      dockerfile: $file
  web:
    build:
      dockerfile: $file
YAML
    echo "COMPOSE_FILE=compose.yaml:$RUNNER_TEMP/images.yaml" >> "$GITHUB_ENV"
    ;;
  *) exit 2 ;;
esac
