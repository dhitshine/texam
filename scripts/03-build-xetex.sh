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
BUILD_TRIPLET="$("${TL_DIR}/build-aux/config.guess")"

mkdir -p "${WORK_DIR}" "${OUT_DIR}" "${SYSROOT}/include" "${SYSROOT}/lib/pkgconfig"

export EM_PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_LIBDIR="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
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
    rm -f "${SYSROOT}/lib/libexpat.la"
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
    rm -f "${SYSROOT}/lib/libfreetype.la"
    # Expose transitive static deps directly in Libs: for pkg-config without --static.
    cat > "${SYSROOT}/lib/pkgconfig/freetype2.pc" <<EOF
prefix=${SYSROOT}
exec_prefix=\${prefix}
libdir=${SYSROOT}/lib
includedir=${SYSROOT}/include/freetype2

Name: FreeType 2
Description: A free, high-quality, and portable font engine.
Version: 26.2.20
Libs: -L\${libdir} -lfreetype -lpng -lz
Cflags: -I\${includedir}
EOF
  )
  maybe_clean_dir "${WORK_DIR}/freetype2"
fi

# 3. graphite2 (static via TeX Live proxy configure — TL strips CMake doc/gr2fonttest dirs)
if [[ ! -f "${SYSROOT}/lib/libgraphite2.a" ]]; then
  echo "Building graphite2..."
  mkdir -p "${WORK_DIR}/graphite2"
  (
    cd "${WORK_DIR}/graphite2"
    emconfigure "${TL_DIR}/libs/graphite2/configure" \
      --build="${BUILD_TRIPLET}" \
      --host="${HOST_TRIPLET}" \
      CFLAGS="${OPT_CFLAGS}" \
      CXXFLAGS="${OPT_CXXFLAGS}"
    emmake make -j"${JOBS}" AR=emar libgraphite2.a
    emmake make -C include/graphite2
    test -f libgraphite2.a
    cp -f libgraphite2.a "${SYSROOT}/lib/libgraphite2.a"
    mkdir -p "${SYSROOT}/include/graphite2"
    cp -fL include/graphite2/*.h "${SYSROOT}/include/graphite2/"
    cat > "${SYSROOT}/lib/pkgconfig/graphite2.pc" <<EOF
prefix=${SYSROOT}
exec_prefix=\${prefix}
libdir=${SYSROOT}/lib
includedir=${SYSROOT}/include

Name: Graphite2
Description: TeX Live Emscripten Graphite2 library
Version: 1.3.14
Libs: -L\${libdir} -lgraphite2
Cflags: -I\${includedir} -DGRAPHITE2_STATIC
EOF
  )
  maybe_clean_dir "${WORK_DIR}/graphite2"
fi

# 4. harfbuzz (static via TeX Live proxy configure, single-threaded -DHB_NO_MT + hb-subset)
if [[ ! -f "${SYSROOT}/lib/libharfbuzz.a" ]]; then
  echo "Building harfbuzz..."
  mkdir -p "${WORK_DIR}/harfbuzz"
  (
    cd "${WORK_DIR}/harfbuzz"
    emconfigure "${TL_DIR}/libs/harfbuzz/configure" \
      --build="${BUILD_TRIPLET}" \
      --host="${HOST_TRIPLET}" \
      --disable-shared \
      --enable-static \
      --with-system-graphite2 \
      CFLAGS="${OPT_CFLAGS}" \
      CXXFLAGS="${OPT_CXXFLAGS}"
    emmake make -j"${JOBS}" AR=emar
    test -f libharfbuzz.a
    cp -f libharfbuzz.a "${SYSROOT}/lib/libharfbuzz.a"
    mkdir -p "${SYSROOT}/include/harfbuzz"
    cp -fL include/*.h "${SYSROOT}/include/harfbuzz/"
    cat > "${SYSROOT}/lib/pkgconfig/harfbuzz.pc" <<EOF
prefix=${SYSROOT}
exec_prefix=\${prefix}
libdir=${SYSROOT}/lib
includedir=${SYSROOT}/include/harfbuzz

Name: harfbuzz
Description: TeX Live Emscripten HarfBuzz library
Version: 14.5.1
Requires.private: graphite2
Libs: -L\${libdir} -lharfbuzz -lgraphite2
Cflags: -I\${includedir}
EOF
    cp -f "${SYSROOT}/lib/pkgconfig/harfbuzz.pc" "${SYSROOT}/lib/pkgconfig/harfbuzz-subset.pc"
  )
  maybe_clean_dir "${WORK_DIR}/harfbuzz"
fi

# 5. fontconfig 2.19.0 (static via Meson — Autotools was removed in Fontconfig 2.16+)
if [[ ! -f "${SYSROOT}/lib/libfontconfig.a" ]]; then
  echo "Building fontconfig ${FONTCONFIG_VERSION} with Meson..."
  mkdir -p "${WORK_DIR}/fontconfig"
  CROSS_FILE="${WORK_DIR}/emscripten-meson-cross.ini"
  MESON_C_ARGS="$(python3 -c 'import sys; print(repr(sys.argv[1].split()))' "${OPT_CFLAGS} -I${SYSROOT}/include")"
  MESON_CXX_ARGS="$(python3 -c 'import sys; print(repr(sys.argv[1].split()))' "${OPT_CXXFLAGS} -I${SYSROOT}/include")"
  MESON_LINK_ARGS="$(python3 -c 'import sys; print(repr(sys.argv[1].split()))' "-L${SYSROOT}/lib")"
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

[properties]
pkg_config_libdir = '${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig'

[built-in options]
c_args = ${MESON_C_ARGS}
cpp_args = ${MESON_CXX_ARGS}
c_link_args = ${MESON_LINK_ARGS}
cpp_link_args = ${MESON_LINK_ARGS}
EOF
  (
    cd "${WORK_DIR}/fontconfig"
    # Copy Fontconfig source locally and disable Meson threads dep for Emscripten
    # (Meson's dependency('threads') adds -pthread/atomics which cannot link into single-threaded WASM).
    rm -rf "${WORK_DIR}/fontconfig-src"
    cp -a "${FC_DIR}" "${WORK_DIR}/fontconfig-src"
    python3 -c "
p = '${WORK_DIR}/fontconfig-src/meson.build'
s = open(p).read()
needle = \"if host_machine.system() != 'windows'\n  thread_dep = dependency('threads')\"
assert needle in s, 'expected thread check in fontconfig meson.build'
s = s.replace(needle, \"if host_machine.system() not in ['windows', 'emscripten']\n  thread_dep = dependency('threads')\", 1)
open(p, 'w').write(s)

# Fontconfig 2.19.0 puts fcpat.c in an uninstalled static_library('patternlib_internal')
# using link_with instead of link_whole, leaving FcPattern* missing from static libfontconfig.a.
psrc = '${WORK_DIR}/fontconfig-src/src/meson.build'
ssrc = open(psrc).read()
pneedle = \"'link_with': [pattern_lib],\"
assert pneedle in ssrc, 'expected pattern_lib link_with in fontconfig src/meson.build'
ssrc = ssrc.replace(pneedle, \"'link_whole': [pattern_lib],\", 1)
open(psrc, 'w').write(ssrc)
"
    # Prevent Meson from passing Emscripten flags (-msimd128) to build-machine tools.
    unset CFLAGS CXXFLAGS CPPFLAGS LDFLAGS
    meson setup . "${WORK_DIR}/fontconfig-src" \
      --cross-file "${CROSS_FILE}" \
      --prefix "${SYSROOT}" \
      --libdir lib \
      --default-library static \
      --buildtype release \
      -Dxml-backend=expat \
      -Dwoff=disabled \
      -Dwoff2=disabled \
      -Dcache-dir=/tmp/fontconfig-cache \
      -Ddefault-fonts-dirs="['/texlive/texmf-dist/fonts']" \
      -Dcache-build=disabled \
      -Ddoc=disabled \
      -Dtests=disabled \
      -Dtools=disabled \
      -Dnls=disabled
    meson compile -j "${JOBS}"
    meson install
    # KPSE_FONTCONFIG_FLAGS runs pkg-config --libs (without --static) then AC_LINK_IFELSE([FcInit()]).
    cat > "${SYSROOT}/lib/pkgconfig/fontconfig.pc" <<EOF
prefix=${SYSROOT}
exec_prefix=\${prefix}
libdir=${SYSROOT}/lib
includedir=${SYSROOT}/include

Name: Fontconfig
Description: Font configuration and customization library
Version: ${FONTCONFIG_VERSION}
Libs: -L\${libdir} -lfontconfig -lexpat -lfreetype -lpng -lz
Cflags: -I\${includedir}
EOF
    # Verify static libfontconfig.a links cleanly via em++ (including FcPattern* from pattern_lib;
    # Emscripten 7.0.5 emcc with LINK_AS_CXX=0 omits libexceptions.js/__resumeException needed by SJLJ).
    cat > fc_smoke.c <<'EOF'
#include <fontconfig/fontconfig.h>
int main(void) {
  FcPattern *p = FcPatternCreate();
  if (p) FcPatternDestroy(p);
  return FcInit() ? 0 : 1;
}
EOF
    em++ ${OPT_CFLAGS} -I"${SYSROOT}/include" fc_smoke.c \
      -L"${SYSROOT}/lib" -lfontconfig -lexpat -lfreetype -lpng -lz -o fc_smoke.js
    rm -f fc_smoke.c fc_smoke.js fc_smoke.wasm
  )
  maybe_clean_dir "${WORK_DIR}/fontconfig"
  maybe_clean_dir "${WORK_DIR}/fontconfig-src"
fi

# 5b. pplib (static via TeX Live proxy configure — required by XeTeX in TeX Live 2026)
if [[ ! -f "${SYSROOT}/lib/libpplib.a" ]]; then
  echo "Building pplib..."
  mkdir -p "${WORK_DIR}/pplib"
  (
    cd "${WORK_DIR}/pplib"
    emconfigure "${TL_DIR}/libs/pplib/configure" \
      --build="${BUILD_TRIPLET}" \
      --host="${HOST_TRIPLET}" \
      --disable-shared \
      --enable-static \
      --with-system-zlib \
      --with-zlib-includes="${SYSROOT}/include" \
      --with-zlib-libdir="${SYSROOT}/lib" \
      CFLAGS="${OPT_CFLAGS}"
    emmake make -j"${JOBS}" AR=emar libpplib.a
    emmake make -C include
    test -f libpplib.a
    cp -f libpplib.a "${SYSROOT}/lib/libpplib.a"
    mkdir -p "${SYSROOT}/include/pplib"
    cp -fL include/*.h "${SYSROOT}/include/pplib/"
  )
  maybe_clean_dir "${WORK_DIR}/pplib"
fi

# 6. teckit (static via TeX Live proxy configure)
if [[ ! -f "${SYSROOT}/lib/libTECkit.a" ]]; then
  echo "Building teckit..."
  mkdir -p "${WORK_DIR}/teckit"
  (
    cd "${WORK_DIR}/teckit"
    emconfigure "${TL_DIR}/libs/teckit/configure" \
      --build="${BUILD_TRIPLET}" \
      --host="${HOST_TRIPLET}" \
      --disable-shared \
      --enable-static \
      --with-system-zlib \
      --with-zlib-includes="${SYSROOT}/include" \
      --with-zlib-libdir="${SYSROOT}/lib" \
      CFLAGS="${OPT_CFLAGS}" \
      CXXFLAGS="${OPT_CXXFLAGS}"
    emmake make -j"${JOBS}" AR=emar libTECkit.a
    emmake make -C include/teckit
    test -f libTECkit.a
    cp -f libTECkit.a "${SYSROOT}/lib/libTECkit.a"
    mkdir -p "${SYSROOT}/include/teckit"
    cp -fL include/teckit/*.h "${SYSROOT}/include/teckit/"
    cat > "${SYSROOT}/lib/pkgconfig/teckit.pc" <<EOF
prefix=${SYSROOT}
exec_prefix=\${prefix}
libdir=${SYSROOT}/lib
includedir=${SYSROOT}/include

Name: teckit
Description: TeX Live Emscripten TECkit library
Version: 2.5.13
Requires.private: zlib
Libs: -L\${libdir} -lTECkit -lz
Cflags: -I\${includedir}
EOF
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
    icu_cv_host_frag=mh-linux \
    ac_cv_header_elf_h=no \
      emconfigure "${ICU_SRC}/source/configure" \
      --build="${BUILD_TRIPLET}" \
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
      CXXFLAGS="${OPT_CXXFLAGS} -frtti"

    # XeTeX only links libicuuc + libicudata (skip unused i18n and wasm tool binaries).
    mkdir -p lib
    emmake make -C stubdata -j"${JOBS}"
    emmake make -C common -j"${JOBS}"
    emmake make -C common install
    test -f "${SYSROOT}/lib/libicuuc.a"
    test -f "${SYSROOT}/include/unicode/uversion.h"

    # TeX Live ships pre-packaged data/in/icudt*l.dat (~22 MB); prune it via native icupkg
    # using config/icu-filter.json and emit portable C via genccode (avoids ELF match-arch failure).
    ICU_NATIVE_LD="${ICU_NATIVE_DIR}/lib:${ICU_NATIVE_DIR}/stubdata:${ICU_NATIVE_DIR}/tools/ctestfw"
    ICU_DAT_IN="$(find "${ICU_SRC}/source/data/in" -maxdepth 1 -name 'icudt*l.dat' | head -n 1)"
    test -f "${ICU_DAT_IN}"
    ICU_DAT_BASE="$(basename "${ICU_DAT_IN}" .dat)"
    ICU_ENTRY="${ICU_DAT_BASE%l}"
    mkdir -p filtered

    LD_LIBRARY_PATH="${ICU_NATIVE_LD}" "${ICU_NATIVE_DIR}/bin/icupkg" \
      --list "${ICU_DAT_IN}" > filtered/all-items.txt

    python3 - "${ICU_FILTER_FILE}" filtered/all-items.txt filtered/remove.txt <<'PYEOF'
import json, re, sys

filter_path, all_path, remove_path = sys.argv[1:4]
cfg = json.load(open(filter_path, encoding="utf-8"))
ff = cfg.get("featureFilters", {})

conv_patterns = [re.compile(p) for p in ff.get("conversion_mappings", {}).get("includelist", [])]
# Canonical ICU .cnv table names for Latin / Windows-125x / MacRoman encodings.
conv_patterns.append(re.compile(r"^(ibm-850|ibm-912|ibm-923|ibm-534[678]|macos-0_)"))
brkitr_rule_patterns = [re.compile(p) for p in ff.get("brkitr_rules", {}).get("includelist", [])]
brkitr_locales = set(ff.get("brkitr_tree", {}).get("includelist", ["root"]))
root_locales = set(cfg.get("localeFilter", {}).get("includelist", ["root"]))

core_icu = {"pnames.icu", "ubidi.icu", "ucase.icu", "uprops.icu", "ulayout.icu", "uemoji.icu"}
if ff.get("cnvalias") == "include":
    core_icu.add("cnvalias.icu")
if ff.get("unames") != "exclude":
    core_icu.add("unames.icu")

kept, removed = [], []
for raw in open(all_path, encoding="utf-8"):
    item = raw.strip()
    if not item:
        continue
    keep = False
    if item in core_icu or item.endswith(".nrm"):
        keep = True
    elif "/" not in item and item.endswith(".res"):
        stem = item[:-4]
        if stem in root_locales or stem in {"pool", "res_index"}:
            keep = True
    elif "/" not in item and item.endswith(".cnv"):
        stem = item[:-4]
        if any(p.search(stem) for p in conv_patterns):
            keep = True
    elif item.startswith("brkitr/"):
        sub = item[len("brkitr/"):]
        if sub.endswith(".res"):
            stem = sub[:-4]
            if stem in brkitr_locales or stem in {"pool", "res_index"}:
                keep = True
        elif sub.endswith(".brk"):
            stem = sub[:-4]
            if any(p.search(stem) for p in brkitr_rule_patterns):
                keep = True
        elif sub.endswith(".dict") and ff.get("brkitr_dictionaries") != "exclude":
            keep = True
    if keep:
        kept.append(item)
    else:
        removed.append(item)

with open(remove_path, "w", encoding="utf-8") as out:
    for item in removed:
        out.write(item + "\n")

print(f"ICU data filter: kept {len(kept)} items, removed {len(removed)} items")
print("Kept items:", ", ".join(kept[:30]) + (" ..." if len(kept) > 30 else ""))
if "cnvalias.icu" not in kept or "brkitr/root.res" not in kept:
    raise SystemExit("Error: required ICU entries missing from kept set")
PYEOF

    LD_LIBRARY_PATH="${ICU_NATIVE_LD}" "${ICU_NATIVE_DIR}/bin/icupkg" \
      --ignore-deps -r filtered/remove.txt "${ICU_DAT_IN}" "filtered/${ICU_DAT_BASE}.dat"

    GENCCODE="${ICU_NATIVE_DIR}/bin/genccode"
    if [[ ! -x "${GENCCODE}" ]]; then
      GENCCODE="${ICU_NATIVE_DIR}/sbin/genccode"
    fi
    LD_LIBRARY_PATH="${ICU_NATIVE_LD}" "${GENCCODE}" \
      -e "${ICU_ENTRY}" -f "${ICU_DAT_BASE}_dat" -d filtered "filtered/${ICU_DAT_BASE}.dat"

    emcc ${OPT_CFLAGS} -DU_STATIC_IMPLEMENTATION -I"${SYSROOT}/include" \
      -c "filtered/${ICU_DAT_BASE}_dat.c" -o "filtered/${ICU_DAT_BASE}_dat.o"
    rm -f "${SYSROOT}/lib/libicudata.a"
    emar rcs "${SYSROOT}/lib/libicudata.a" "filtered/${ICU_DAT_BASE}_dat.o"

    # Ensure pkg-config icu-uc + icu-io resolves static libicuuc + libicudata even with --disable-icuio.
    cat > "${SYSROOT}/lib/pkgconfig/icu-uc.pc" <<EOF
prefix=${SYSROOT}
exec_prefix=\${prefix}
libdir=${SYSROOT}/lib
includedir=${SYSROOT}/include

Name: icu-uc
Description: International Components for Unicode: Common and Data libraries
Version: 78.2
Libs: -L\${libdir} -licuuc -licudata
Cflags: -I\${includedir} -DU_STATIC_IMPLEMENTATION
EOF
    cat > "${SYSROOT}/lib/pkgconfig/icu-io.pc" <<EOF
prefix=${SYSROOT}
exec_prefix=\${prefix}
libdir=${SYSROOT}/lib
includedir=${SYSROOT}/include

Name: icu-io
Description: Stub pkg-config entry for TeX Live kpse-icu-flags (XeTeX uses icu-uc only)
Version: 78.2
Requires: icu-uc
Libs:
Cflags: -I\${includedir} -DU_STATIC_IMPLEMENTATION
EOF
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
    --build="${BUILD_TRIPLET}" \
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
    --with-system-zlib \
    --with-zlib-includes="${SYSROOT}/include" \
    --with-zlib-libdir="${SYSROOT}/lib" \
    --with-system-libpng \
    --with-system-freetype2 \
    --with-system-graphite2 \
    --with-system-harfbuzz \
    --with-system-teckit \
    --with-system-icu \
    ICU_CONFIG=false \
    FT2_CONFIG=false \
    kpse_cv_have_fontconfig=yes \
    kpse_cv_fontconfig_includes="-I${SYSROOT}/include" \
    kpse_cv_fontconfig_libs="-L${SYSROOT}/lib -lfontconfig -lexpat -lfreetype -lpng -lz" \
    BUILDCC=gcc \
    BUILDCFLAGS="-O2" \
    BUILDCPPFLAGS="" \
    BUILDLDFLAGS="" \
    CFLAGS="${OPT_CFLAGS}" \
    CXXFLAGS="${OPT_CXXFLAGS}" \
    CPPFLAGS="-I${SYSROOT}/include -I${SYSROOT}/include/pplib -I${SYSROOT}/include/freetype2 -I${SYSROOT}/include/harfbuzz -DGRAPHITE2_STATIC -DU_STATIC_IMPLEMENTATION" \
    LDFLAGS="-L${SYSROOT}/lib"

  # Generate web2c C sources first, then rewrite xeqlevel's negative static offset
  # (`#define xeqlevel (zzzaa - (int)(intbase))` where intbase*2 ~ 13.3 MB > &zzzaa).
  # In 32-bit WebAssembly, LLVM/wasm-ld wraps (&zzzaa - intbase*2) to 0xFFxxxxxx inside
  # `i32.load16_u offset=0xFFxxxxxx`, which WebAssembly evaluates in 33-bit unsigned math
  # (> 4 GiB -> instant RuntimeError: memory access out of bounds in unsave()).
  emmake make -j"${JOBS}" xetexd.h xetex0.c xetexini.c \
    PPLIB_INCLUDES="-I${SYSROOT}/include/pplib" \
    PPLIB_LIBS="${SYSROOT}/lib/libpplib.a" \
    PPLIB_DEPEND=""

  python3 - <<'PYEOF'
import re

hdr = open("xetexd.h", encoding="utf-8").read()
pat = re.compile(
    r"(EXTERN\s+quarterword\s*)"
    r"#define\s+xeqlevel\s*\(\s*(\w+)\s*-\s*([^\n]+)\)\s*\n"
    r"(\s*\2\s*\[[^\]]+\]\s*;)"
)
m = pat.search(hdr)
if not m:
    ctx = [ln for ln in hdr.splitlines() if "xeqlevel" in ln or "zzzaa" in ln]
    raise AssertionError(f"Expected web2c shifted array macro for xeqlevel in xetexd.h; matching lines: {ctx[:10]}")
decl_prefix = m.group(1)
arr_name = m.group(2)
lower_expr = m.group(3).strip()
arr_decl = m.group(4)
replacement = (
    f"{decl_prefix}{arr_decl}\n"
    f"static inline quarterword *texam_xeqlevel_base(void) {{\n"
    f"  quarterword *p = {arr_name};\n"
    f'  __asm__("" : "+r"(p));\n'
    f"  return p;\n"
    f"}}\n"
)
hdr_new = hdr[:m.start()] + replacement + hdr[m.end():]
open("xetexd.h", "w", encoding="utf-8").write(hdr_new)

def rewrite_xeqlevel_subscripts(src):
    out = []
    i = 0
    count = 0
    n = len(src)
    token = re.compile(r"\bxeqlevel\s*\[")
    while i < n:
        mm = token.search(src, i)
        if not mm:
            out.append(src[i:])
            break
        out.append(src[i:mm.start()])
        j = mm.end()
        depth = 1
        while j < n and depth > 0:
            if src[j] == "[":
                depth += 1
            elif src[j] == "]":
                depth -= 1
            j += 1
        assert depth == 0, "Unbalanced bracket in xeqlevel subscript"
        inner = src[mm.end():j - 1]
        out.append(f"texam_xeqlevel_base()[({inner}) - ({lower_expr})]")
        count += 1
        i = j
    return "".join(out), count

total = 0
for fname in ("xetexini.c", "xetex0.c"):
    src = open(fname, encoding="utf-8").read()
    rewritten, c = rewrite_xeqlevel_subscripts(src)
    assert not re.search(r"\bxeqlevel\b", rewritten), f"Unrewritten xeqlevel reference left in {fname}"
    if c:
        open(fname, "w", encoding="utf-8").write(rewritten)
    total += c

assert total >= 5, f"Expected >= 5 xeqlevel subscript rewrites, got {total}"
print(f"Rewrote {total} xeqlevel accesses (array {arr_name}, lower {lower_expr}) with opaque WASM base pointer barrier.")
PYEOF

  emmake make -j"${JOBS}" xetex \
    PPLIB_INCLUDES="-I${SYSROOT}/include/pplib" \
    PPLIB_LIBS="${SYSROOT}/lib/libpplib.a" \
    PPLIB_DEPEND=""

  # Dedicated final em++ link step preserves all Automake-built static libs & objects
  # and prevents libtool from stripping Emscripten -s* flags.
  mapfile -t XE_OBJS < <(find . -maxdepth 3 -name 'xetex-*.o' | sort)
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
    "${SYSROOT}/lib/libpplib.a" \
    "${SYSROOT}/lib/libpng.a" \
    "${SYSROOT}/lib/libz.a" \
    "${SYSROOT}/lib/libkpathsea.a" \
    -o "${OUT_DIR}/xetex.mjs"
)

echo "Optimizing xetex.wasm with wasm-opt..."
WASM_OPT="$(command -v wasm-opt || echo /emsdk/upstream/bin/wasm-opt)"
"${WASM_OPT}" ${WASM_OPT_FLAGS} "${OUT_DIR}/xetex.wasm" -o "${OUT_DIR}/xetex.wasm"

# Guard against LLVM/wasm-ld wrapping negative static offsets (>= 0x80000000) into WASM load/store immediates.
python3 - "${OUT_DIR}/xetex.wasm" <<'PYEOF'
import sys

buf = open(sys.argv[1], "rb").read()
def read_uleb(i):
    val, shift = 0, 0
    while True:
        b = buf[i]; i += 1
        val |= (b & 0x7f) << shift
        if not (b & 0x80):
            return val, i
        shift += 7

i = 8
code_start = code_end = 0
while i < len(buf):
    sec_id = buf[i]; i += 1
    sec_len, i = read_uleb(i)
    if sec_id == 10:
        code_start, code_end = i, i + sec_len
        break
    i += sec_len

bad = []
for off in range(code_start, code_end - 6):
    op = buf[off]
    if 0x28 <= op <= 0x3e and buf[off + 1] <= 3:
        if (buf[off + 2] & 0x80) and (buf[off + 3] & 0x80) and (buf[off + 4] & 0x80) and (buf[off + 5] & 0x80) and (0x08 <= buf[off + 6] <= 0x0f):
            val, _ = read_uleb(off + 2)
            bad.append((hex(off), hex(op), hex(val)))

if bad:
    raise SystemExit(f"Error: wrapped high-bit WASM load/store offset(s) in xetex.wasm: {bad[:10]}")
print("Verified xetex.wasm has 0 wrapped negative memory offsets.")
PYEOF

maybe_clean_dir "${WORK_DIR}"
echo "Built ${OUT_DIR}/xetex.wasm ($(wc -c < "${OUT_DIR}/xetex.wasm") bytes)"
