#!/usr/bin/env bash
# Stage 3a: Build bibtex8 Engine Module -> ${OUT_DIR}/bibtex8.{wasm,mjs}
# Compiles objects/archives cleanly with Automake, then links final ES6 WASM via emcc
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
WORK_DIR="${WORK_DIR:-${REPO_ROOT}/build/bibtex8}"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist}"
TL_DIR="${SRC_DIR}/texlive-${TEXLIVE_VERSION}-source"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 2)}"

OPT_CFLAGS="$(texam_cflags)"
LINK_FLAGS="$(texam_link_flags bibtex8)"
WASM_OPT_FLAGS="$(texam_wasm_opt_flags)"

mkdir -p "${WORK_DIR}" "${OUT_DIR}"
BUILD_TRIPLET="$("${TL_DIR}/build-aux/config.guess")"
export EM_PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_LIBDIR="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"

(
  cd "${WORK_DIR}"
  # Build bibtex8 objects cleanly with Automake (explicitly exclude bibtexu/ICU).
  emconfigure "${TL_DIR}/texk/bibtex-x/configure" \
    --build="${BUILD_TRIPLET}" \
    --host=wasm32-unknown-emscripten \
    --prefix=/texlive \
    --disable-shared \
    --enable-static \
    --enable-bibtex8 \
    --disable-bibtexu \
    --disable-native-texlive-build \
    --with-system-kpathsea \
    CFLAGS="${OPT_CFLAGS}" \
    CPPFLAGS="-I${SYSROOT}/include" \
    LDFLAGS="-L${SYSROOT}/lib"

  # Compile all Automake object files without letting libtool strip Emscripten -s flags.
  emmake make -j"${JOBS}" bibtex8

  mapfile -t BIB_OBJS < <(find . -maxdepth 3 -name 'bibtex8-*.o' -o -name 'bibtex-*.o' | sort)
  if (( ${#BIB_OBJS[@]} == 0 )); then
    echo "Error: no bibtex8 object files found in ${WORK_DIR}" >&2
    exit 1
  fi

  emcc ${LINK_FLAGS} \
    "${BIB_OBJS[@]}" \
    "${SYSROOT}/lib/texam_runtime.o" \
    "${SYSROOT}/lib/libkpathsea.a" \
    -o "${OUT_DIR}/bibtex8.mjs"
)

echo "Optimizing bibtex8.wasm with wasm-opt..."
WASM_OPT="$(command -v wasm-opt || echo /emsdk/upstream/bin/wasm-opt)"
"${WASM_OPT}" ${WASM_OPT_FLAGS} "${OUT_DIR}/bibtex8.wasm" -o "${OUT_DIR}/bibtex8.wasm"

maybe_clean_dir "${WORK_DIR}"
echo "Built ${OUT_DIR}/bibtex8.wasm ($(wc -c < "${OUT_DIR}/bibtex8.wasm") bytes)"
