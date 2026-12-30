#!/usr/bin/env bash
# Stage 1: Build native host tools required to cross-compile Web2C and ICU.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "${SCRIPT_DIR}/lib/common.sh"
load_versions

SRC_DIR="${SRC_DIR:-${REPO_ROOT}/build/src}"
NATIVE_BUILD_DIR="${NATIVE_BUILD_DIR:-${REPO_ROOT}/build/native}"
TL_DIR="${SRC_DIR}/texlive-${TEXLIVE_VERSION}-source"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 2)}"

if [[ ! -d "${TL_DIR}" ]]; then
  echo "Error: TeX Live source not found at ${TL_DIR}. Run scripts/00-fetch-source.sh first." >&2
  exit 1
fi

mkdir -p "${NATIVE_BUILD_DIR}"

# 1. Native kpathsea + Web2C code generators (tangle, ctangle, tie, otangle, web2c).
WEB2C_NATIVE_DIR="${NATIVE_BUILD_DIR}/web2c-tools"
KPS_NATIVE_DIR="${NATIVE_BUILD_DIR}/kpathsea"
mkdir -p "${KPS_NATIVE_DIR}" "${WEB2C_NATIVE_DIR}"

if [[ ! -f "${KPS_NATIVE_DIR}/libkpathsea.la" ]]; then
  echo "Building native kpathsea..."
  (
    cd "${KPS_NATIVE_DIR}"
    "${TL_DIR}/texk/kpathsea/configure" --disable-shared --enable-static
    make -j"${JOBS}"
  )
fi

KPS_NATIVE_INC="${NATIVE_BUILD_DIR}/kpathsea-include"
KPS_NATIVE_PKGCONFIG="${KPS_NATIVE_INC}/lib/pkgconfig"
if [[ ! -f "${KPS_NATIVE_INC}/kpathsea/paths.h" || ! -f "${KPS_NATIVE_PKGCONFIG}/kpathsea.pc" ]]; then
  mkdir -p "${KPS_NATIVE_INC}/kpathsea" "${KPS_NATIVE_PKGCONFIG}"
  cp -f "${TL_DIR}/texk/kpathsea/"*.h "${KPS_NATIVE_INC}/kpathsea/"
  cp -f "${KPS_NATIVE_DIR}/"*.h "${KPS_NATIVE_INC}/kpathsea/"
  cat > "${KPS_NATIVE_PKGCONFIG}/kpathsea.pc" <<EOF
prefix=${KPS_NATIVE_INC}
exec_prefix=\${prefix}
libdir=${KPS_NATIVE_DIR}/.libs
includedir=${KPS_NATIVE_INC}

Name: kpathsea
Description: TeX Live native kpathsea library
Version: 6.4.0
Libs: -L\${libdir} -lkpathsea
Cflags: -I\${includedir}
EOF
fi

if [[ ! -x "${WEB2C_NATIVE_DIR}/tangle" || ! -x "${WEB2C_NATIVE_DIR}/otangle" || ! -x "${WEB2C_NATIVE_DIR}/ctangle" || ! -x "${WEB2C_NATIVE_DIR}/tie" ]]; then
  echo "Building native Web2C host tools (tangle, ctangle, tie, otangle, web2c)..."
  (
    cd "${WEB2C_NATIVE_DIR}"
    PKG_CONFIG_PATH="${KPS_NATIVE_PKGCONFIG}" \
    PKG_CONFIG_LIBDIR="${KPS_NATIVE_PKGCONFIG}" \
    "${TL_DIR}/texk/web2c/configure" \
      --disable-all-pkgs \
      --disable-native-texlive-build \
      --disable-shared \
      --enable-static \
      --without-x \
      --disable-mf \
      --disable-mf-nowin \
      --disable-tex \
      --disable-pdftex \
      --disable-xetex \
      --disable-luatex \
      --disable-luahbtex \
      --disable-mp \
      --disable-web-progs \
      --with-system-kpathsea
    make -j"${JOBS}" tangle ctangle tie otangle web2c/stamp-web2c web2c/stamp-fixwrites web2c/stamp-splitup web2c/stamp-makecpool
  )
fi

# 2. Native ICU cross-build directory (icupkg, genrb, pkgdata) with Lean Core Unicode filter.
if [[ "${SKIP_NATIVE_ICU:-0}" != "1" ]]; then
  ICU_NATIVE_DIR="${NATIVE_BUILD_DIR}/icu"
  ICU_SRC_DIR="$(find "${TL_DIR}/libs/icu" -maxdepth 2 -type d -name 'icu-src' | head -n 1)"
  if [[ -z "${ICU_SRC_DIR}" || ! -x "${ICU_SRC_DIR}/source/configure" ]]; then
    echo "Error: ICU source configure script not found under ${TL_DIR}/libs/icu" >&2
    exit 1
  fi

  mkdir -p "${ICU_NATIVE_DIR}"
  if [[ ! -x "${ICU_NATIVE_DIR}/bin/pkgdata" ]]; then
    echo "Building native ICU cross-build tools with ICU_DATA_FILTER_FILE..."
    (
      cd "${ICU_NATIVE_DIR}"
      ICU_DATA_FILTER_FILE="${REPO_ROOT}/config/icu-filter.json" \
        "${ICU_SRC_DIR}/source/configure" \
        --disable-shared \
        --enable-static \
        --disable-tests \
        --disable-samples \
        --disable-extras \
        --disable-icuio \
        --disable-layoutex \
        --with-data-packaging=static
      make -j"${JOBS}"
    )
  fi
fi

echo "Stage 1 complete: native host tools ready in ${NATIVE_BUILD_DIR}"
