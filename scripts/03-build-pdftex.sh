#!/usr/bin/env bash
# Stage 3c: Build split pdftex Engine Module -> ${OUT_DIR}/pdftex.{wasm,mjs}
# Links only kpathsea, zlib, libpng, xpdf, synctex, and texam_runtime.o (no ICU/HarfBuzz/Fontconfig).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "${SCRIPT_DIR}/lib/common.sh"
# shellcheck source=lib/emscripten-flags.sh
source "${SCRIPT_DIR}/lib/emscripten-flags.sh"
load_versions

SRC_DIR="${SRC_DIR:-${REPO_ROOT}/build/src}"
NATIVE_BUILD_DIR="${NATIVE_BUILD_DIR:-${REPO_ROOT}/build/native}"
SYSROOT="${SYSROOT:-${REPO_ROOT}/build/sysroot}"
WORK_DIR="${WORK_DIR:-${REPO_ROOT}/build/pdftex}"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist}"
TL_DIR="${SRC_DIR}/texlive-${TEXLIVE_VERSION}-source"
WEB2C_TOOLS="${NATIVE_BUILD_DIR}/web2c-tools"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 2)}"

OPT_CFLAGS="$(texam_cflags)"
OPT_CXXFLAGS="$(texam_cxxflags)"
LINK_FLAGS="$(texam_link_flags pdftex)"
WASM_OPT_FLAGS="$(texam_wasm_opt_flags)"

mkdir -p "${WORK_DIR}" "${OUT_DIR}"
BUILD_TRIPLET="$("${TL_DIR}/build-aux/config.guess")"
export EM_PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_LIBDIR="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"

export PATH="${WEB2C_TOOLS}:${PATH}"
export TANGLE="${WEB2C_TOOLS}/tangle"
export CTANGLE="${WEB2C_TOOLS}/ctangle"
export TIE="${WEB2C_TOOLS}/tie"
export OTANGLE="${WEB2C_TOOLS}/otangle"

(
  cd "${WORK_DIR}"
  emconfigure "${TL_DIR}/texk/web2c/configure" \
    --build="${BUILD_TRIPLET}" \
    --host=wasm32-unknown-emscripten \
    --prefix=/texlive \
    --disable-all-pkgs \
    --disable-native-texlive-build \
    --disable-shared \
    --enable-static \
    --without-x \
    --enable-pdftex \
    --enable-synctex \
    --disable-tex \
    --disable-etex \
    --disable-xetex \
    --disable-luatex \
    --disable-luajittex \
    --disable-luahbtex \
    --disable-luajithbtex \
    --disable-ptex \
    --disable-eptex \
    --disable-uptex \
    --disable-euptex \
    --disable-hitex \
    --disable-mf \
    --disable-mf-nowin \
    --disable-mp \
    --disable-pmp \
    --disable-upmp \
    --disable-aleph \
    --disable-web-progs \
    --disable-debug \
    --with-system-kpathsea \
    --with-system-zlib \
    --with-zlib-includes="${SYSROOT}/include" \
    --with-zlib-libdir="${SYSROOT}/lib" \
    --with-system-libpng \
    BUILDCC=gcc \
    BUILDCFLAGS="-O2" \
    BUILDCPPFLAGS="" \
    BUILDLDFLAGS="" \
    CFLAGS="${OPT_CFLAGS}" \
    CXXFLAGS="${OPT_CXXFLAGS}" \
    CPPFLAGS="-I${SYSROOT}/include -I${SYSROOT}/include/xpdf" \
    LDFLAGS="-L${SYSROOT}/lib"

  # TeX Live 2026 KPSE_XPDF_SYSTEM_FLAGS is a no-op, so override XPDF_* at make time.
  # Set XPDF_DEPEND="" so Automake does not trigger the in-tree ../../libs/xpdf rebuild rule.
  emmake make -j"${JOBS}" pdftex \
    XPDF_INCLUDES="-DPDF_PARSER_ONLY -I${SYSROOT}/include/xpdf -I${SYSROOT}/include/xpdf/goo -I${SYSROOT}/include/xpdf/xpdf -I${SYSROOT}/include/xpdf/fofi" \
    XPDF_LIBS="${SYSROOT}/lib/libxpdf.a" \
    XPDF_DEPEND=""

  # Dedicated final em++ link step preserves all Automake-built static libs & objects
  # and prevents libtool from stripping Emscripten -s* flags.
  mapfile -t PDF_OBJS < <(find . -maxdepth 3 -name 'pdftex-*.o' | sort)
  mapfile -t PDF_LIBS < <(find . -maxdepth 3 \( -name 'libpdftex.a' -o -name 'libsynctex.a' -o -name 'libmd5.a' -o -name 'lib.a' \) | sort)
  if (( ${#PDF_OBJS[@]} == 0 )); then
    echo "Error: no pdftex object files found in ${WORK_DIR}" >&2
    exit 1
  fi

  em++ ${LINK_FLAGS} \
    "${PDF_OBJS[@]}" \
    "${PDF_LIBS[@]}" \
    "${SYSROOT}/lib/texam_runtime.o" \
    "${SYSROOT}/lib/libxpdf.a" \
    "${SYSROOT}/lib/libpng.a" \
    "${SYSROOT}/lib/libz.a" \
    "${SYSROOT}/lib/libkpathsea.a" \
    -o "${OUT_DIR}/pdftex.mjs"
)

echo "Optimizing pdftex.wasm with wasm-opt..."
WASM_OPT="$(command -v wasm-opt || echo /emsdk/upstream/bin/wasm-opt)"
"${WASM_OPT}" ${WASM_OPT_FLAGS} "${OUT_DIR}/pdftex.wasm" -o "${OUT_DIR}/pdftex.wasm"

# Guard against accidental linking of XeTeX font/shaping/Unicode libraries.
LLVM_NM="$(command -v llvm-nm || echo /emsdk/upstream/bin/llvm-nm)"
if [[ -x "${LLVM_NM}" ]]; then
  if "${LLVM_NM}" "${OUT_DIR}/pdftex.wasm" 2>/dev/null | grep -Eqi '(icudt|hb_shape|FcConfig|FT_Init_FreeType)'; then
    echo "Error: pdftex.wasm unexpectedly contains ICU/HarfBuzz/Fontconfig/FreeType symbols!" >&2
    exit 1
  fi
fi

maybe_clean_dir "${WORK_DIR}"
echo "Built ${OUT_DIR}/pdftex.wasm ($(wc -c < "${OUT_DIR}/pdftex.wasm") bytes)"
