#!/usr/bin/env bash
# Stage 2: Cross-compile shared core static libraries into SYSROOT via Emscripten.
# Libraries: zlib, libpng, kpathsea, xpdf, libpaper + texam_runtime.o
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "${SCRIPT_DIR}/lib/common.sh"
# shellcheck source=lib/emscripten-flags.sh
source "${SCRIPT_DIR}/lib/emscripten-flags.sh"
load_versions

SRC_DIR="${SRC_DIR:-${REPO_ROOT}/build/src}"
WORK_DIR="${WORK_DIR:-${REPO_ROOT}/build/core-libs}"
SYSROOT="${SYSROOT:-${REPO_ROOT}/build/sysroot}"
TL_DIR="${SRC_DIR}/texlive-${TEXLIVE_VERSION}-source"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 2)}"

OPT_CFLAGS="$(texam_cflags)"
OPT_CXXFLAGS="$(texam_cxxflags)"
HOST_TRIPLET="wasm32-unknown-emscripten"
BUILD_TRIPLET="$("${TL_DIR}/build-aux/config.guess")"

if [[ ! -d "${TL_DIR}" ]]; then
  echo "Error: TeX Live source not found at ${TL_DIR}. Run scripts/00-fetch-source.sh first." >&2
  exit 1
fi

mkdir -p "${WORK_DIR}" "${SYSROOT}/include" "${SYSROOT}/lib/pkgconfig"

export EM_PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_PATH="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export PKG_CONFIG_LIBDIR="${SYSROOT}/lib/pkgconfig:${SYSROOT}/share/pkgconfig"
export CFLAGS="${OPT_CFLAGS}"
export CXXFLAGS="${OPT_CXXFLAGS}"
export CPPFLAGS="-I${SYSROOT}/include"
export LDFLAGS="-L${SYSROOT}/lib"

# 1. Shared runtime shim (flush_streams + EPERM system/popen/pclose stubs)
echo "Compiling texam_runtime.o..."
emcc ${OPT_CFLAGS} -c "${REPO_ROOT}/runtime/texam_runtime.c" -o "${SYSROOT}/lib/texam_runtime.o"

# 2. zlib-ng (static, zlib-compat API replacing stock scalar zlib)
if [[ ! -f "${SYSROOT}/lib/libz.a" ]]; then
  echo "Building zlib-ng ${ZLIB_NG_VERSION} (ZLIB_COMPAT=ON)..."
  ZLIB_NG_SRC="${SRC_DIR}/zlib-ng-${ZLIB_NG_VERSION}"
  if [[ ! -d "${ZLIB_NG_SRC}" ]]; then
    echo "Error: zlib-ng source not found at ${ZLIB_NG_SRC}. Run scripts/00-fetch-source.sh first." >&2
    exit 1
  fi
  mkdir -p "${WORK_DIR}/zlib-ng"
  (
    cd "${WORK_DIR}/zlib-ng"
    emcmake cmake "${ZLIB_NG_SRC}" \
      -G Ninja \
      -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_INSTALL_PREFIX="${SYSROOT}" \
      -DCMAKE_INSTALL_LIBDIR=lib \
      -DBUILD_SHARED_LIBS=OFF \
      -DZLIB_COMPAT=ON \
      -DWITH_NATIVE_INSTRUCTIONS=OFF \
      -DWITH_OPTIM=ON \
      -DWITH_NEW_STRATEGIES=ON \
      -DBUILD_TESTING=OFF \
      -DZLIB_ENABLE_TESTS=OFF \
      -DWITH_GTEST=OFF \
      -DWITH_BENCHMARKS=OFF \
      -DCMAKE_C_FLAGS="${OPT_CFLAGS}"
    emmake cmake --build . -j "${JOBS}"
    emmake cmake --install .
    test -f "${SYSROOT}/lib/libz.a"
    test -f "${SYSROOT}/include/zlib.h"
  )
  maybe_clean_dir "${WORK_DIR}/zlib-ng"
fi

# 3. libpng (static via TeX Live proxy configure, linked against zlib)
if [[ ! -f "${SYSROOT}/lib/libpng.a" ]]; then
  echo "Building libpng..."
  mkdir -p "${WORK_DIR}/libpng"
  (
    cd "${WORK_DIR}/libpng"
    emconfigure "${TL_DIR}/libs/libpng/configure" \
      --build="${BUILD_TRIPLET}" \
      --host="${HOST_TRIPLET}" \
      --disable-shared \
      --enable-static \
      --with-system-zlib \
      --with-zlib-includes="${SYSROOT}/include" \
      --with-zlib-libdir="${SYSROOT}/lib" \
      CFLAGS="${OPT_CFLAGS}" \
      CPPFLAGS="-I${SYSROOT}/include" \
      LDFLAGS="-L${SYSROOT}/lib"
    emmake make -j"${JOBS}" AR=emar
    test -f libpng.a
    cp -f libpng.a "${SYSROOT}/lib/libpng.a"
    cp -fL include/*.h "${SYSROOT}/include/"
    cat > "${SYSROOT}/lib/pkgconfig/libpng.pc" <<EOF
prefix=${SYSROOT}
exec_prefix=\${prefix}
libdir=${SYSROOT}/lib
includedir=${SYSROOT}/include

Name: libpng
Description: TeX Live Emscripten libpng library
Version: 1.6.59
Requires.private: zlib
Libs: -L\${libdir} -lpng -lz
Cflags: -I\${includedir}
EOF
    cp -f "${SYSROOT}/lib/pkgconfig/libpng.pc" "${SYSROOT}/lib/pkgconfig/libpng16.pc"
  )
  maybe_clean_dir "${WORK_DIR}/libpng"
fi

# 4. kpathsea (static, --prefix=/texlive with default TEXMFCNF=/texlive/texmf-dist/web2c)
if [[ ! -f "${SYSROOT}/lib/libkpathsea.a" ]]; then
  echo "Building kpathsea..."
  mkdir -p "${WORK_DIR}/kpathsea"
  (
    cd "${WORK_DIR}/kpathsea"
    ac_cv_func_fork=no \
    ac_cv_func_vfork=no \
    ac_cv_func_posix_spawn=no \
    ac_cv_func_putenv=yes \
    ac_cv_func_setenv=yes \
    emconfigure "${TL_DIR}/texk/kpathsea/configure" \
      --build="${BUILD_TRIPLET}" \
      --host="${HOST_TRIPLET}" \
      --prefix=/texlive \
      --libdir=/texlive/lib \
      --includedir=/texlive/include \
      --disable-shared \
      --enable-static \
      --disable-native-texlive-build \
      --without-x \
      --disable-debug \
      TEXMFCNF='/texlive/texmf-dist/web2c' \
      CFLAGS="${OPT_CFLAGS} -DDEFAULT_TEXMFCNF='\"/texlive/texmf-dist/web2c\"'"
    emmake make -j"${JOBS}" libkpathsea.la
    test -f .libs/libkpathsea.a
    cp -f .libs/libkpathsea.a "${SYSROOT}/lib/libkpathsea.a"
    mkdir -p "${SYSROOT}/include/kpathsea"
    cp -f "${TL_DIR}/texk/kpathsea/"*.h "${SYSROOT}/include/kpathsea/"
    cp -f *.h "${SYSROOT}/include/kpathsea/"
    cp -f c-auto.h "${SYSROOT}/include/kpathsea/c-auto.h"
    cp -f paths.h "${SYSROOT}/include/kpathsea/paths.h"
    cat > "${SYSROOT}/lib/pkgconfig/kpathsea.pc" <<EOF
prefix=${SYSROOT}
exec_prefix=\${prefix}
libdir=${SYSROOT}/lib
includedir=${SYSROOT}/include

Name: kpathsea
Description: TeX Live Emscripten kpathsea library
Version: 6.4.0
Libs: -L\${libdir} -lkpathsea
Cflags: -I\${includedir}
EOF
  )
  maybe_clean_dir "${WORK_DIR}/kpathsea"
  maybe_clean_dir "${WORK_DIR}/kpathsea-stage"
fi

# 5. libpaper (static via TeX Live proxy configure)
if [[ ! -f "${SYSROOT}/lib/libpaper.a" ]]; then
  echo "Building libpaper..."
  mkdir -p "${WORK_DIR}/libpaper"
  (
    cd "${WORK_DIR}/libpaper"
    emconfigure "${TL_DIR}/libs/libpaper/configure" \
      --build="${BUILD_TRIPLET}" \
      --host="${HOST_TRIPLET}" \
      --disable-shared \
      --enable-static \
      CFLAGS="${OPT_CFLAGS}"
    emmake make -j"${JOBS}" AR=emar libpaper.a
    emmake make -C include
    test -f libpaper.a
    cp -f libpaper.a "${SYSROOT}/lib/libpaper.a"
    cp -fL include/*.h "${SYSROOT}/include/"
  )
  maybe_clean_dir "${WORK_DIR}/libpaper"
fi

# 6. xpdf (static, TeX Live's bundled PDF embedding library)
if [[ ! -f "${SYSROOT}/lib/libxpdf.a" ]]; then
  echo "Building xpdf..."
  mkdir -p "${WORK_DIR}/xpdf"
  (
    cd "${WORK_DIR}/xpdf"
    emconfigure "${TL_DIR}/libs/xpdf/configure" \
      --build="${BUILD_TRIPLET}" \
      --host="${HOST_TRIPLET}" \
      --prefix="${SYSROOT}" \
      --disable-shared \
      --enable-static \
      --with-system-zlib \
      --with-zlib-includes="${SYSROOT}/include" \
      --with-zlib-libdir="${SYSROOT}/lib" \
      --with-system-libpng \
      --with-libpng-includes="${SYSROOT}/include" \
      --with-libpng-libdir="${SYSROOT}/lib" \
      CFLAGS="${OPT_CFLAGS}" \
      CXXFLAGS="${OPT_CXXFLAGS}"
    emmake make -j"${JOBS}" AR=emar
    if [[ -f libxpdf.a ]]; then
      cp -f libxpdf.a "${SYSROOT}/lib/libxpdf.a"
    elif [[ -f .libs/libxpdf.a ]]; then
      cp -f .libs/libxpdf.a "${SYSROOT}/lib/libxpdf.a"
    else
      echo "Error: libxpdf.a not found after building libs/xpdf" >&2
      exit 1
    fi
    mkdir -p "${SYSROOT}/include/xpdf"
    for sub in xpdf goo fofi; do
      cp -a "${TL_DIR}/libs/xpdf/xpdf-src/${sub}" "${SYSROOT}/include/xpdf/"
    done
    test -f aconf.h
    cp -f aconf.h "${SYSROOT}/include/xpdf/aconf.h"
  )
  maybe_clean_dir "${WORK_DIR}/xpdf"
fi

echo "Stage 2 complete: core static libs installed in ${SYSROOT}"
