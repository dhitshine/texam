/*
 * Shared C runtime shim linked into every TeXam WebAssembly Engine Module.
 *
 * Provides:
 *   1. flush_streams() - flushes all buffered stdio FILE* streams after
 *      EXIT_RUNTIME=0 unwinds exit() / callMain().
 *   2. Hardened system(), popen(), and pclose() overrides that unconditionally
 *      fail with EPERM/EBADF as compile-time defense-in-depth alongside
 *      kpathsea's disabled shell_escape.
 */

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

EMSCRIPTEN_KEEPALIVE
void flush_streams(void) {
  fflush(NULL);
}

int system(const char *command) {
  (void)command;
  errno = EPERM;
  return -1;
}

FILE *popen(const char *command, const char *type) {
  (void)command;
  (void)type;
  errno = EPERM;
  return NULL;
}

int pclose(FILE *stream) {
  (void)stream;
  errno = EBADF;
  return -1;
}
