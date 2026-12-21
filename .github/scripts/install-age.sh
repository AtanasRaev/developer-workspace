#!/usr/bin/env bash
set -euo pipefail

# The digest is for the official Linux amd64 release archive.
version=v1.4.0
sha256=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd
directory="$(mktemp -d "${RUNNER_TEMP}/age.XXXXXX")"
cd "${directory}"
curl --fail --silent --show-error --location --retry 3 --output age.tar.gz \
  "https://github.com/FiloSottile/age/releases/download/${version}/age-${version}-linux-amd64.tar.gz"
echo "${sha256}  age.tar.gz" | sha256sum --check -
tar -xzf age.tar.gz age/age age/age-keygen
echo "${directory}/age" >> "${GITHUB_PATH}"
"${directory}/age/age" --version
