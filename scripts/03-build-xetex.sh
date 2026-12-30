#!/usr/bin/env bash
# Stage 3d: Build XeTeX-only static deps (incl. Minimal ICU Profile & Fontconfig)
# and link split xetex Engine Module -> ${OUT_DIR}/xetex.{wasm,mjs}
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
WORK_DIR="${WORK_DIR:-${REPO_ROOT}/build/xetex}"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist}"
TL_DIR="${SRC_DIR}/texlive-${TEXLIVE_VERSION}-source"
FC_DIR="${SRC_DIR}/fontconfig-${FONTCONFIG_VERSION}"
EXPAT_DIR="${SRC_DIR}/expat-${EXPAT_VERSION}"
WEB2C_TOOLS="${NATIVE_BUILD_DIR}/web2c-tools"
ICU_NATIVE_DIR="${NATIVE_BUILD_DIR}/icu"
ICU_FILTER_FILE="${REPO_ROOT}/config/icu-filter.json"
MAX_ICU_DATA_BYTES="${MAX_ICU_DATA_BYTES:-3000000}"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 2)}"

OPT_CFLAGS="$(texam_cflags)"
OPT_CXXFLAGS="$(texam_cxxflags)"
LINK_FLAGS="$(texam_link_flags xetex)"
WASM_OPT_FLAGS="$(texam_wasm_opt_flags)"
HOST_TRIPLET="wasm32-unknown-emscripten"

mkdir -p "${WORK_DIR}" "${OUT_DIR}" "${SYSROOT}/include" "${SYSROOT}/lib/pkgconfig"

export PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig"
export PKG_CONFIG_LIBDIR="${SYSROOT}/lib/pkgconfig"
export CFLAGS="${OPT_CFLAGS}"
export CXXFLAGS="${OPT_CXXFLAGS}"
export CPPFLAGS="-I${SYSROOT}/include"
export LDFLAGS="-L${SYSROOT}/lib"

# 1. expat (static)
if [[ ! -f "${SYSROOT}/lib/libexpat.a" ]]; then
  echo "Building expat ${EXPAT_VERSION}..."
  mkdir -p "${WORK_DIR}/expat"
  (
    cd "${WORK_DIR}/expat"
    emconfigure "${EXPAT_DIR}/configure" \
      --host="${HOST_TRIPLET}" \
      --prefix="${SYSROOT}" \
      --disable-shared \
      --enable-static \
      --without-xmlwf \
      --without-examples \
      --without-tests \
      --without-docbook
    emmake make -j"${JOBS}"
    emmake make install
  )
  maybe_clean_dir "${WORK_DIR}/expat"
fi

# 2. freetype2 (static)
if [[ ! -f "${SYSROOT}/lib/libfreetype.a" ]]; then
  echo "Building freetype2..."
  FT_SRC="$(find "${TL_DIR}/libs/freetype2" -maxdepth 2 -type d -name 'freetype-src' | head -n 1)"
  mkdir -p "${WORK_DIR}/freetype2"
  (
    cd "${WORK_DIR}/freetype2"
    emconfigure "${FT_SRC}/configure" \
      --host="${HOST_TRIPLET}" \
      --prefix="${SYSROOT}" \
      --disable-shared \
      --enable-static \
      --with-zlib=yes \
      --with-png=yes \
      --with-harfbuzz=no \
      --with-bzip2=no \
      --with-brotli=no
    emmake make -j"${JOBS}"
    emmake make install
  )
  maybe_clean_dir "${WORK_DIR}/freetype2"
fi

# 3. graphite2 (static)
if [[ ! -f "${SYSROOT}/lib/libgraphite2.a" ]]; then
  echo "Building graphite2..."
  GR_SRC="$(find "${TL_DIR}/libs/graphite2" -maxdepth 2 -type d -name 'graphite2-src' | head -n 1)"
  mkdir -p "${WORK_DIR}/graphite2"
  (
    cd "${WORK_DIR}/graphite2"
    emcmake cmake -S "${GR_SRC}" -B . \
      -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_INSTALL_PREFIX="${SYSROOT}" \
      -DBUILD_SHARED_LIBS=OFF \
      -DGRAPHITE2_TESTS=OFF \
      -DCMAKE_C_FLAGS="${OPT_CFLAGS}" \
      -DCMAKE_CXX_FLAGS="${OPT_CXXFLAGS}"
    emmake make -j"${JOBS}"
    emmake make install
  )
  maybe_clean_dir "${WORK_DIR}/graphite2"
fi

# 4. harfbuzz (static, with freetype2 + graphite2)
if [[ ! -f "${SYSROOT}/lib/libharfbuzz.a" ]]; then
  echo "Building harfbuzz..."
  HB_SRC="$(find "${TL_DIR}/libs/harfbuzz" -maxdepth 2 -type d -name 'harfbuzz-src' | head -n 1)"
  mkdir -p "${WORK_DIR}/harfbuzz"
  (
    cd "${WORK_DIR}/harfbuzz"
    emconfigure "${HB_SRC}/configure" \
      --host="${HOST_TRIPLET}" \
      --prefix="${SYSROOT}" \
      --disable-shared \
      --enable-static \
      --with-freetype=yes \
      --with-graphite2=yes \
      --with-glib=no \
      --with-icu=no \
      --with-cairo=no \
      --with-gobject=no \
      CFLAGS="${OPT_CFLAGS}" \
      CXXFLAGS="${OPT_CXXFLAGS}"
    emmake make -j"${JOBS}"
    emmake make install
  )
  maybe_clean_dir "${WORK_DIR}/harfbuzz"
fi

# 5. fontconfig 2.19.0 (static via Meson — Autotools was removed in Fontconfig 2.16+)
if [[ ! -f "${SYSROOT}/lib/libfontconfig.a" ]]; then
  echo "Building fontconfig ${FONTCONFIG_VERSION} with Meson..."
  mkdir -p "${WORK_DIR}/fontconfig"
  CROSS_FILE="${WORK_DIR}/emscripten-meson-cross.ini"
  MESON_C_ARGS="$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1].split()))' "${OPT_CFLAGS}")"
  MESON_CXX_ARGS="$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1].split()))' "${OPT_CXXFLAGS}")"
  cat > "${CROSS_FILE}" <<EOF
[binaries]
c = 'emcc'
cpp = 'em++'
ar = 'emar'
strip = 'true'
pkg-config = 'pkg-config'

[host_machine]
system = 'emscripten'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'

[built-in options]
c_args = ${MESON_C_ARGS}
cpp_args = ${MESON_CXX_ARGS}
EOF
  (
    cd "${WORK_DIR}/fontconfig"
    meson setup . "${FC_DIR}" \
      --cross-file "${CROSS_FILE}" \
      --prefix "${SYSROOT}" \
      --libdir lib \
      --default-library static \
      --buildtype release \
      -Dcache-dir=/tmp/fontconfig-cache \
      -Ddefault-fonts-dirs="['/texlive/texmf-dist/fonts']" \
      -Dcache-build=disabled \
      -Ddoc=disabled \
      -Dtests=disabled \
      -Dtools=disabled \
      -Dnls=disabled
    meson compile -j "${JOBS}"
    meson install
  )
  maybe_clean_dir "${WORK_DIR}/fontconfig"
fi

# 6. teckit (static)
if [[ ! -f "${SYSROOT}/lib/libTECkit.a" ]]; then
  echo "Building teckit..."
  TK_SRC="$(find "${TL_DIR}/libs/teckit" -maxdepth 2 -type d -name 'TECkit-src' | head -n 1)"
  mkdir -p "${WORK_DIR}/teckit"
  (
    cd "${WORK_DIR}/teckit"
    emconfigure "${TK_SRC}/configure" \
      --host="${HOST_TRIPLET}" \
      --prefix="${SYSROOT}" \
      --disable-shared \
      --enable-static \
      --with-system-zlib \
      CFLAGS="${OPT_CFLAGS}" \
      CXXFLAGS="${OPT_CXXFLAGS}"
    emmake make -j"${JOBS}"
    emmake make install
  )
  maybe_clean_dir "${WORK_DIR}/teckit"
fi

# 7. ICU (static, Lean Core Unicode profile embedded via icudt*_dat)
if [[ ! -f "${SYSROOT}/lib/libicudata.a" ]]; then
  echo "Building ICU (Minimal ICU Profile: ${ICU_FILTER_FILE})..."
  ICU_SRC="$(find "${TL_DIR}/libs/icu" -maxdepth 2 -type d -name 'icu-src' | head -n 1)"
  mkdir -p "${WORK_DIR}/icu"
  (
    cd "${WORK_DIR}/icu"
    ICU_DATA_FILTER_FILE="${ICU_FILTER_FILE}" \
      emconfigure "${ICU_SRC}/source/configure" \
      --host="${HOST_TRIPLET}" \
      --prefix="${SYSROOT}" \
      --with-cross-build="${ICU_NATIVE_DIR}" \
      --with-data-packaging=static \
      --disable-shared \
      --enable-static \
      --disable-dyload \
      --disable-layout \
      --disable-layoutex \
      --disable-icuio \
      --disable-extras \
      --disable-samples \
      --disable-tests \
      --disable-strict \
      CFLAGS="${OPT_CFLAGS}" \
      CXXFLAGS="${OPT_CXXFLAGS}"
    emmake make -j"${JOBS}"
    emmake make install
  )
  maybe_clean_dir "${WORK_DIR}/icu"
fi

# Guard against accidental ICU bloat (Review Focus #3).
ICU_DATA_BYTES="$(wc -c < "${SYSROOT}/lib/libicudata.a")"
echo "libicudata.a raw size: ${ICU_DATA_BYTES} bytes (hard limit: ${MAX_ICU_DATA_BYTES} bytes)"
if command -v brotli >/dev/null 2>&1; then
  echo "libicudata.a brotli size: $(brotli -q 11 -c "${SYSROOT}/lib/libicudata.a" | wc -c) bytes"
fi
if (( ICU_DATA_BYTES > MAX_ICU_DATA_BYTES )); then
  echo "Error: libicudata.a (${ICU_DATA_BYTES} B) exceeds Lean Core Unicode cap (${MAX_ICU_DATA_BYTES} B)!" >&2
  exit 1
fi

# 8. Build xetex Engine Module only.
export PATH="${WEB2C_TOOLS}:${PATH}"
export TANGLE="${WEB2C_TOOLS}/tangle"
export CTANGLE="${WEB2C_TOOLS}/ctangle"
export TIE="${WEB2C_TOOLS}/tie"
export OTANGLE="${WEB2C_TOOLS}/otangle"

mkdir -p "${WORK_DIR}/web2c"
(
  cd "${WORK_DIR}/web2c"
  emconfigure "${TL_DIR}/texk/web2c/configure" \
    --host="${HOST_TRIPLET}" \
    --prefix=/texlive \
    --disable-all-pkgs \
    --disable-native-texlive-build \
    --disable-shared \
    --enable-static \
    --without-x \
    --enable-xetex \
    --enable-synctex \
    --disable-tex \
    --disable-etex \
    --disable-pdftex \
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
    --with-kpathsea-includes="${SYSROOT}/include" \
    --with-kpathsea-libdir="${SYSROOT}/lib" \
    --with-system-zlib \
    --with-zlib-includes="${SYSROOT}/include" \
    --with-zlib-libdir="${SYSROOT}/lib" \
    --with-system-libpng \
    --with-libpng-includes="${SYSROOT}/include" \
    --with-libpng-libdir="${SYSROOT}/lib" \
    --with-system-xpdf \
    --with-xpdf-includes="${SYSROOT}/include/xpdf" \
    --with-xpdf-libdir="${SYSROOT}/lib" \
    --with-system-freetype2 \
    --with-freetype2-includes="${SYSROOT}/include/freetype2" \
    --with-freetype2-libdir="${SYSROOT}/lib" \
    --with-system-graphite2 \
    --with-graphite2-includes="${SYSROOT}/include" \
    --with-graphite2-libdir="${SYSROOT}/lib" \
    --with-system-harfbuzz \
    --with-harfbuzz-includes="${SYSROOT}/include/harfbuzz" \
    --with-harfbuzz-libdir="${SYSROOT}/lib" \
    --with-system-teckit \
    --with-teckit-includes="${SYSROOT}/include/teckit" \
    --with-teckit-libdir="${SYSROOT}/lib" \
    --with-system-icu \
    --with-icu-includes="${SYSROOT}/include" \
    --with-icu-libdir="${SYSROOT}/lib" \
    CFLAGS="${OPT_CFLAGS}" \
    CXXFLAGS="${OPT_CXXFLAGS}" \
    CPPFLAGS="-I${SYSROOT}/include -I${SYSROOT}/include/xpdf -I${SYSROOT}/include/freetype2 -I${SYSROOT}/include/harfbuzz" \
    LDFLAGS="-L${SYSROOT}/lib"

  emmake make -j"${JOBS}" xetex

  # Dedicated final em++ link step preserves all Automake-built static libs & objects
  # and prevents libtool from stripping Emscripten -s* flags.
  mapfile -t XE_OBJS < <(find . -maxdepth 2 -name 'xetex-*.o' | sort)
  mapfile -t XE_LIBS < <(find . -maxdepth 3 \( -name 'libxetex.a' -o -name 'libsynctex.a' -o -name 'libmd5.a' -o -name 'lib.a' \) | sort)
  if (( ${#XE_OBJS[@]} == 0 )); then
    echo "Error: no xetex object files found in ${WORK_DIR}" >&2
    exit 1
  fi

  em++ ${LINK_FLAGS} \
    "${XE_OBJS[@]}" \
    "${XE_LIBS[@]}" \
    "${SYSROOT}/lib/texam_runtime.o" \
    "${SYSROOT}/lib/libharfbuzz.a" \
    "${SYSROOT}/lib/libgraphite2.a" \
    "${SYSROOT}/lib/libfontconfig.a" \
    "${SYSROOT}/lib/libexpat.a" \
    "${SYSROOT}/lib/libfreetype.a" \
    "${SYSROOT}/lib/libTECkit.a" \
    "${SYSROOT}/lib/libicuuc.a" \
    "${SYSROOT}/lib/libicudata.a" \
    "${SYSROOT}/lib/libxpdf.a" \
    "${SYSROOT}/lib/libpng.a" \
    "${SYSROOT}/lib/libz.a" \
    "${SYSROOT}/lib/libkpathsea.a" \
    -o "${OUT_DIR}/xetex.mjs"
)

echo "Optimizing xetex.wasm with wasm-opt..."
wasm-opt ${WASM_OPT_FLAGS} "${OUT_DIR}/xetex.wasm" -o "${OUT_DIR}/xetex.wasm"

maybe_clean_dir "${WORK_DIR}"
echo "Built ${OUT_DIR}/xetex.wasm ($(wc -c < "${OUT_DIR}/xetex.wasm") bytes)"
