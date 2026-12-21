#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ "$#" != 2 || ! -f "$1/database.dump.age" || ! -f "$1/manifest.json.age" || ! -f "$2" ]]; then
  echo 'Usage: test-production-restore.sh BACKUP_DIRECTORY AGE_IDENTITY_FILE' >&2
  exit 1
fi

if ! version="$(age --version 2>/dev/null)"; then
  echo 'Install age to restore the backup. Post-quantum identities require age 1.3.0 or later.' >&2
  exit 1
fi
if grep -q '^AGE-SECRET-KEY-PQ-1' -- "$2"; then
  number='(0|[1-9][0-9]*)'
  suffix='[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*'
  version_pattern="^v?${number}[.]${number}[.]${number}(-${suffix})?([+]${suffix})?$"
  if [[ ! "${version}" =~ ${version_pattern} ]] ||
    (( BASH_REMATCH[1] < 1 || (BASH_REMATCH[1] == 1 && BASH_REMATCH[2] < 3) )); then
    echo 'This post-quantum identity requires age 1.3.0 or later. Update age before you restore the backup.' >&2
    exit 1
  fi
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
scratch="$(mktemp -d /tmp/devws-restore.XXXXXX)"
cleanup() {
  if [[ -f "${scratch}/data/postmaster.pid" ]]; then
    if ! pg_ctl -D "${scratch}/data" -m immediate -w stop > /dev/null 2>&1; then
      printf 'Could not stop scratch PostgreSQL. Stop it and remove %s.\n' "${scratch}" >&2
      exit 1
    fi
  fi
  rm -rf -- "${scratch}"
}
trap cleanup EXIT

# Start a new server without a TCP listener. Do not use any existing PostgreSQL server.
if ! initdb -D "${scratch}/data" --username=restore_owner --auth=trust > "${scratch}/init.log" 2>&1 ||
  ! pg_ctl -D "${scratch}/data" -l "${scratch}/postgres.log" -o "-h '' -k ${scratch} -p 5432" -w start > /dev/null 2>&1; then
  echo 'Could not start scratch PostgreSQL. Check the local PostgreSQL tools.' >&2
  exit 1
fi

if ! env -i PATH="${PATH}" createdb -w -h "${scratch}" -p 5432 -U restore_owner restore_test 2> /dev/null ||
  ! age --decrypt -i "$2" "$1/database.dump.age" |
    env -i PATH="${PATH}" pg_restore -w -h "${scratch}" -p 5432 -U restore_owner -d restore_test \
      --clean --if-exists --no-owner --no-acl --single-transaction 2> /dev/null; then
  echo 'Could not restore the encrypted archive into scratch PostgreSQL.' >&2
  exit 1
fi
age --decrypt -i "$2" "$1/manifest.json.age" |
  node "${script_dir}/../../apps/web/scripts/production-backup.ts" check-restore "${scratch}"
