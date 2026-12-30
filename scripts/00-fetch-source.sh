#!/usr/bin/env bash
# Stage 0: Fetch, SHA-256 verify, selectively extract, and patch upstream sources.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "${SCRIPT_DIR}/lib/common.sh"
load_versions

SRC_DIR="${SRC_DIR:-${REPO_ROOT}/build/src}"
TARBALL_DIR="${TARBALL_DIR:-${REPO_ROOT}/.cache/tarballs}"
TL_DIR="${SRC_DIR}/texlive-${TEXLIVE_VERSION}-source"
FC_DIR="${SRC_DIR}/fontconfig-${FONTCONFIG_VERSION}"
EXPAT_DIR="${SRC_DIR}/expat-${EXPAT_VERSION}"

TL_TARBALL="${TARBALL_DIR}/texlive-${TEXLIVE_VERSION}-source.tar.xz"
FC_TARBALL="${TARBALL_DIR}/fontconfig-${FONTCONFIG_VERSION}.tar.xz"
EXPAT_TARBALL="${TARBALL_DIR}/expat-${EXPAT_VERSION}.tar.bz2"

mkdir -p "${SRC_DIR}" "${TARBALL_DIR}"

download_verified "${TEXLIVE_TARBALL_URL}" "${TL_TARBALL}" "${TEXLIVE_TARBALL_SHA256}"
if [[ "${SKIP_XETEX_DEPS:-0}" != "1" ]]; then
  download_verified "${FONTCONFIG_TARBALL_URL}" "${FC_TARBALL}" "${FONTCONFIG_TARBALL_SHA256}"
  download_verified "${EXPAT_TARBALL_URL}" "${EXPAT_TARBALL}" "${EXPAT_TARBALL_SHA256}"
fi

if [[ ! -d "${TL_DIR}" ]]; then
  echo "Extracting TeX Live ${TEXLIVE_VERSION} (selected subtrees)..."
  TOP="texlive-${TEXLIVE_VERSION}-source"
  tar -xJf "${TL_TARBALL}" -C "${SRC_DIR}" \
    "${TOP}/configure" \
    "${TOP}/configure.ac" \
    "${TOP}/Makefile.in" \
    "${TOP}/Makefile.am" \
    "${TOP}/aclocal.m4" \
    "${TOP}/build-aux" \
    "${TOP}/m4" \
    "${TOP}/libs/zlib" \
    "${TOP}/libs/libpng" \
    "${TOP}/libs/xpdf" \
    "${TOP}/libs/libpaper" \
    "${TOP}/libs/freetype2" \
    "${TOP}/libs/graphite2" \
    "${TOP}/libs/harfbuzz" \
    "${TOP}/libs/icu" \
    "${TOP}/libs/teckit" \
    "${TOP}/texk/kpathsea" \
    "${TOP}/texk/web2c" \
    "${TOP}/texk/dvipdfm-x" \
    "${TOP}/texk/bibtex-x" \
    "${TOP}/texk/make" \
    "${TOP}/utils/README" \
    2>/dev/null || tar -xJf "${TL_TARBALL}" -C "${SRC_DIR}" \
    "${TOP}/configure" \
    "${TOP}/configure.ac" \
    "${TOP}/Makefile.in" \
    "${TOP}/Makefile.am" \
    "${TOP}/aclocal.m4" \
    "${TOP}/build-aux" \
    "${TOP}/m4" \
    "${TOP}/libs/zlib" \
    "${TOP}/libs/libpng" \
    "${TOP}/libs/xpdf" \
    "${TOP}/libs/libpaper" \
    "${TOP}/libs/freetype2" \
    "${TOP}/libs/graphite2" \
    "${TOP}/libs/harfbuzz" \
    "${TOP}/libs/icu" \
    "${TOP}/libs/teckit" \
    "${TOP}/texk/kpathsea" \
    "${TOP}/texk/web2c" \
    "${TOP}/texk/dvipdfm-x" \
    "${TOP}/texk/bibtex-x" \
    "${TOP}/texk/make"
fi

if [[ "${SKIP_XETEX_DEPS:-0}" != "1" ]]; then
  if [[ ! -d "${FC_DIR}" ]]; then
    echo "Extracting fontconfig ${FONTCONFIG_VERSION}..."
    tar -xJf "${FC_TARBALL}" -C "${SRC_DIR}"
  fi
  if [[ ! -d "${EXPAT_DIR}" ]]; then
    echo "Extracting expat ${EXPAT_VERSION}..."
    tar -xjf "${EXPAT_TARBALL}" -C "${SRC_DIR}"
  fi
fi

# Apply explicit numbered patches in deterministic order.
shopt -s nullglob
PATCHES=("${REPO_ROOT}"/patches/*.patch)
shopt -u nullglob

for patch_file in "${PATCHES[@]}"; do
  target_dir="${TL_DIR}"
  if head -n 1 "${patch_file}" | grep -qi '^# target: fontconfig'; then
    if [[ "${SKIP_XETEX_DEPS:-0}" == "1" ]]; then
      echo "Skipping fontconfig patch (SKIP_XETEX_DEPS=1): $(basename "${patch_file}")"
      continue
    fi
    target_dir="${FC_DIR}"
  elif head -n 1 "${patch_file}" | grep -qi '^# target: expat'; then
    if [[ "${SKIP_XETEX_DEPS:-0}" == "1" ]]; then
      echo "Skipping expat patch (SKIP_XETEX_DEPS=1): $(basename "${patch_file}")"
      continue
    fi
    target_dir="${EXPAT_DIR}"
  fi

  marker="${target_dir}/.texam-applied-$(basename "${patch_file}")"
  if [[ -f "${marker}" ]]; then
    echo "Patch already applied: $(basename "${patch_file}")"
    continue
  fi

  echo "Applying patch $(basename "${patch_file}") -> ${target_dir}"
  patch -d "${target_dir}" -p1 --batch --forward < "${patch_file}"
  touch "${marker}"
done

if [[ "${CLEAN_INTERMEDIATES:-0}" == "1" ]]; then
  echo "Cleaning downloaded tarballs..."
  rm -rf "${TARBALL_DIR}"
fi

echo "Stage 0 complete: sources ready in ${SRC_DIR}"
