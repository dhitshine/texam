#!/usr/bin/env bash
# Stage 3b: Build xdvipdfmx Engine Module -> ${OUT_DIR}/xdvipdfmx.{wasm,mjs}
# Compiles objects cleanly with Automake, then links final ES6 WASM via emcc
# (never overriding Automake *_LDADD on the make CLI).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "${SCRIPT_DIR}/lib/common.sh"
# shellcheck source=lib/emscripten-flags.sh
source "${SCRIPT_DIR}/lib/emscripten-flags.sh"
load_versions

SRC_DIR="${SRC_DIR:-${REPO_ROOT}/build/src}"
SYSROOT="${SYSROOT:-${REPO_ROOT}/build/sysroot}"
WORK_DIR="${WORK_DIR:-${REPO_ROOT}/build/xdvipdfmx}"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist}"
TL_DIR="${SRC_DIR}/texlive-${TEXLIVE_VERSION}-source"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 2)}"

OPT_CFLAGS="$(texam_cflags)"
LINK_FLAGS="$(texam_link_flags xdvipdfmx)"
WASM_OPT_FLAGS="$(texam_wasm_opt_flags)"

mkdir -p "${WORK_DIR}" "${OUT_DIR}"
BUILD_TRIPLET="$("${TL_DIR}/build-aux/config.guess")"
export EM_PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_LIBDIR="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"

(
  cd "${WORK_DIR}"
  emconfigure "${TL_DIR}/texk/dvipdfm-x/configure" \
    --build="${BUILD_TRIPLET}" \
    --host=wasm32-unknown-emscripten \
    --prefix=/texlive \
    --disable-shared \
    --enable-static \
    --disable-native-texlive-build \
    --with-system-kpathsea \
    --with-system-zlib \
    --with-zlib-includes="${SYSROOT}/include" \
    --with-zlib-libdir="${SYSROOT}/lib" \
    --with-system-libpng \
    --with-system-libpaper \
    --with-libpaper-includes="${SYSROOT}/include" \
    --with-libpaper-libdir="${SYSROOT}/lib" \
    CFLAGS="${OPT_CFLAGS}" \
    CPPFLAGS="-I${SYSROOT}/include" \
    LDFLAGS="-L${SYSROOT}/lib"

  emmake make -j"${JOBS}" xdvipdfmx

  # texk/dvipdfm-x/Makefile.am has no per-target xdvipdfmx_CPPFLAGS prefix,
  # so Automake compiles objects directly as *.o (agl.o, dvipdfmx.o, etc.).
  mapfile -t DPX_OBJS < <(find . -maxdepth 1 -name '*.o' | sort)
  if (( ${#DPX_OBJS[@]} == 0 )); then
    echo "Error: no xdvipdfmx object files found in ${WORK_DIR}" >&2
    exit 1
  fi

  emcc ${LINK_FLAGS} \
    "${DPX_OBJS[@]}" \
    "${SYSROOT}/lib/texam_runtime.o" \
    "${SYSROOT}/lib/libpng.a" \
    "${SYSROOT}/lib/libz.a" \
    "${SYSROOT}/lib/libpaper.a" \
    "${SYSROOT}/lib/libkpathsea.a" \
    -o "${OUT_DIR}/xdvipdfmx.mjs"
)

echo "Optimizing xdvipdfmx.wasm with wasm-opt..."
WASM_OPT="$(command -v wasm-opt || echo /emsdk/upstream/bin/wasm-opt)"
"${WASM_OPT}" ${WASM_OPT_FLAGS} "${OUT_DIR}/xdvipdfmx.wasm" -o "${OUT_DIR}/xdvipdfmx.wasm"

maybe_clean_dir "${WORK_DIR}"
echo "Built ${OUT_DIR}/xdvipdfmx.wasm ($(wc -c < "${OUT_DIR}/xdvipdfmx.wasm") bytes)"
