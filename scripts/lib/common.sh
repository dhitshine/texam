#!/usr/bin/env bash
# Shared helper utilities for TeXam build scripts.

if [[ -z "${TEXAM_COMMON_SH_LOADED:-}" ]]; then
  TEXAM_COMMON_SH_LOADED=1
  REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fi

load_versions() {
  local versions_file="${1:-${REPO_ROOT}/versions.env}"
  if [[ ! -f "${versions_file}" ]]; then
    echo "Error: versions file not found: ${versions_file}" >&2
    return 1
  fi
  # shellcheck source=/dev/null
  source "${versions_file}"
}

compute_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${file}" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "${file}" | awk '{print $1}'
  else
    echo "Error: neither sha256sum nor shasum is available" >&2
    return 1
  fi
}

verify_sha256() {
  local file="$1"
  local expected="$2"
  local actual
  if [[ ! -f "${file}" ]]; then
    echo "Error: file missing for SHA-256 check: ${file}" >&2
    return 1
  fi
  actual="$(compute_sha256 "${file}")"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "Error: SHA-256 mismatch for ${file}" >&2
    echo "  expected: ${expected}" >&2
    echo "  actual:   ${actual}" >&2
    return 1
  fi
}

download_verified() {
  local url="$1"
  local dest="$2"
  local expected_sha256="$3"
  local tmp="${dest}.tmp.$$"

  mkdir -p "$(dirname "${dest}")"
  if [[ -f "${dest}" ]]; then
    if verify_sha256 "${dest}" "${expected_sha256}" 2>/dev/null; then
      echo "Cache hit (verified): ${dest}"
      return 0
    fi
    echo "Cached file failed verification, re-downloading: ${dest}" >&2
    rm -f "${dest}"
  fi

  echo "Downloading ${url} -> ${dest}"
  if ! curl -fsSL --retry 3 --retry-delay 2 "${url}" -o "${tmp}"; then
    rm -f "${tmp}"
    echo "Error: failed to download ${url}" >&2
    return 1
  fi

  if ! verify_sha256 "${tmp}" "${expected_sha256}"; then
    rm -f "${tmp}"
    return 1
  fi
  mv -f "${tmp}" "${dest}"
}

maybe_clean_dir() {
  local dir="$1"
  if [[ "${CLEAN_INTERMEDIATES:-0}" == "1" && -d "${dir}" ]]; then
    echo "Cleaning intermediate directory: ${dir}"
    rm -rf "${dir}"
  fi
}
