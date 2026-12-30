#!/usr/bin/env bash
# Single source of truth for Emscripten compile, link, and wasm-opt flags.

_TEXAM_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
_TEXAM_POST_JS="${_TEXAM_REPO_ROOT}/runtime/texam_post.js"

texam_cflags() {
  printf '%s' "-O3 -flto -msimd128 -mbulk-memory -mnontrapping-fptoint -msign-ext -mtail-call -mextended-const"
}

texam_cxxflags() {
  printf '%s' "-O3 -flto -fno-rtti -msimd128 -mbulk-memory -mnontrapping-fptoint -msign-ext -mtail-call -mextended-const"
}

texam_wasm_opt_flags() {
  printf '%s' "-O3 --converge --enable-simd --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-tail-call --enable-extended-const --strip-debug"
}

texam_link_flags() {
  local module_name="${1:-}"
  local initial_mem max_mem stack_size

  case "${module_name}" in
    pdftex)
      initial_mem="32MB"
      max_mem="1GB"
      stack_size="2MB"
      ;;
    xetex)
      initial_mem="64MB"
      max_mem="1GB"
      stack_size="2MB"
      ;;
    xdvipdfmx)
      initial_mem="32MB"
      max_mem="1GB"
      stack_size="1MB"
      ;;
    bibtex8)
      initial_mem="16MB"
      max_mem="256MB"
      stack_size="1MB"
      ;;
    *)
      echo "Unknown module: ${module_name} (expected: pdftex, xetex, xdvipdfmx, bibtex8)" >&2
      return 1
      ;;
  esac

  printf '%s' \
    "-O3 -flto -msimd128 -mbulk-memory -mnontrapping-fptoint -msign-ext -mtail-call -mextended-const" \
    " -sMODULARIZE=1" \
    " -sEXPORT_ES6=1" \
    " -sENVIRONMENT=web,worker,node" \
    " -sMIN_CHROME_VERSION=114" \
    " -sMIN_FIREFOX_VERSION=121" \
    " -sMIN_SAFARI_VERSION=180000" \
    " -sINVOKE_RUN=0" \
    " -sEXIT_RUNTIME=0" \
    " -sFORCE_FILESYSTEM=1" \
    " -sALLOW_MEMORY_GROWTH=1" \
    " -sASSERTIONS=0" \
    " -sEXPORTED_RUNTIME_METHODS=['FS','MEMFS','ENV','callMain']" \
    " -sEXPORTED_FUNCTIONS=['_main','_flush_streams']" \
    " --post-js ${_TEXAM_POST_JS}" \
    " -sINITIAL_MEMORY=${initial_mem}" \
    " -sMAXIMUM_MEMORY=${max_mem}" \
    " -sSTACK_SIZE=${stack_size}"
}
