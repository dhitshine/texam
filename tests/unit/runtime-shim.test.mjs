import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const RUNTIME_C = path.join(REPO_ROOT, 'runtime/texam_runtime.c');

test('runtime shim blocks system()/popen()/pclose() with EPERM/EBADF and flushes streams', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'texam-runtime-test-'));
  try {
    const harnessPath = path.join(tmpDir, 'harness.c');
    const binPath = path.join(tmpDir, 'harness');
    fs.writeFileSync(
      harnessPath,
      `
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>

extern void flush_streams(void);

int main(void) {
  errno = 0;
  int sys_rc = system("echo pwned");
  int sys_err = errno;
  if (sys_rc != -1 || sys_err != EPERM) {
    fprintf(stderr, "system expected (-1, %d) got (%d, %d)\\n", EPERM, sys_rc, sys_err);
    return 1;
  }

  errno = 0;
  FILE *fp = popen("echo pwned", "r");
  int pop_err = errno;
  if (fp != NULL || pop_err != EPERM) {
    fprintf(stderr, "popen expected (NULL, %d) got (%p, %d)\\n", EPERM, (void *)fp, pop_err);
    return 2;
  }

  errno = 0;
  FILE *volatile null_fp = NULL;
  int pc_rc = pclose(null_fp);
  int pc_err = errno;
  if (pc_rc != -1 || pc_err != EBADF) {
    fprintf(stderr, "pclose expected (-1, %d) got (%d, %d)\\n", EBADF, pc_rc, pc_err);
    return 3;
  }

  fputs("flushed-ok", stdout);
  flush_streams();
  return 0;
}
`,
    );

    execFileSync('gcc', ['-Wall', '-Wextra', '-Werror', harnessPath, RUNTIME_C, '-o', binPath], {
      encoding: 'utf8',
    });
    const out = execFileSync(binPath, [], { encoding: 'utf8' });
    assert.equal(out, 'flushed-ok');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('fetch and native build scripts pass bash syntax check', () => {
  for (const rel of ['scripts/00-fetch-source.sh', 'scripts/01-build-native-tools.sh']) {
    execFileSync('bash', ['-n', path.join(REPO_ROOT, rel)], { encoding: 'utf8' });
  }
});
