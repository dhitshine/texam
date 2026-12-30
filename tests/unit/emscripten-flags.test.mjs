import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

const FLAGS_SCRIPT = path.resolve(import.meta.dirname, '../../scripts/lib/emscripten-flags.sh');

function runFlagFn(expr) {
  return execFileSync('bash', ['-euo', 'pipefail', '-c', `source "${FLAGS_SCRIPT}" && ${expr}`], {
    encoding: 'utf8',
  }).trim();
}

test('compile flags enforce modern SIMD128 baseline and -O3 -flto', () => {
  const cflags = runFlagFn('texam_cflags');
  const cxxflags = runFlagFn('texam_cxxflags');
  const optFlags = runFlagFn('texam_wasm_opt_flags');

  for (const flag of [
    '-O3',
    '-flto',
    '-msimd128',
    '-mbulk-memory',
    '-mnontrapping-fptoint',
    '-msign-ext',
    '-mtail-call',
    '-mextended-const',
  ]) {
    assert.ok(cflags.split(/\s+/).includes(flag), `cflags missing ${flag}: ${cflags}`);
    assert.ok(cxxflags.split(/\s+/).includes(flag), `cxxflags missing ${flag}: ${cxxflags}`);
  }
  assert.ok(cxxflags.split(/\s+/).includes('-fno-rtti'), `cxxflags missing -fno-rtti: ${cxxflags}`);

  for (const flag of [
    '-O3',
    '--converge',
    '--enable-simd',
    '--enable-bulk-memory',
    '--enable-nontrapping-float-to-int',
    '--enable-sign-ext',
    '--enable-tail-call',
    '--enable-extended-const',
    '--strip-debug',
  ]) {
    assert.ok(optFlags.split(/\s+/).includes(flag), `wasm-opt flags missing ${flag}: ${optFlags}`);
  }
});

test('link flags enforce classic MEMFS ES6 ABI and forbid WASMFS/pthreads/closure', () => {
  const expectedLimits = {
    pdftex: { initial: '32MB', max: '1GB', stack: '2MB' },
    xetex: { initial: '64MB', max: '1GB', stack: '2MB' },
    xdvipdfmx: { initial: '32MB', max: '1GB', stack: '1MB' },
    bibtex8: { initial: '16MB', max: '256MB', stack: '1MB' },
  };

  for (const [mod, limits] of Object.entries(expectedLimits)) {
    const flags = runFlagFn(`texam_link_flags ${mod}`);
    for (const required of [
      '-O3',
      '-flto',
      '-sMODULARIZE=1',
      '-sEXPORT_ES6=1',
      '-sENVIRONMENT=web,worker,node',
      '-sINVOKE_RUN=0',
      '-sEXIT_RUNTIME=0',
      '-sFORCE_FILESYSTEM=1',
      '-sALLOW_MEMORY_GROWTH=1',
      '-sASSERTIONS=0',
      "-sEXPORTED_RUNTIME_METHODS=['FS','MEMFS','ENV','callMain']",
      "-sEXPORTED_FUNCTIONS=['_main','_flush_streams']",
      '--post-js ',
      `-sINITIAL_MEMORY=${limits.initial}`,
      `-sMAXIMUM_MEMORY=${limits.max}`,
      `-sSTACK_SIZE=${limits.stack}`,
    ]) {
      assert.ok(flags.includes(required), `${mod} link flags missing ${required}: ${flags}`);
    }

    for (const forbidden of ['USE_ES6_IMPORT_META=0', 'WASMFS', '-pthread', 'SHARED_MEMORY', '--closure']) {
      assert.ok(!flags.includes(forbidden), `${mod} link flags must not contain ${forbidden}: ${flags}`);
    }
  }
});

test('link flags reject unknown module name', () => {
  assert.throws(
    () => runFlagFn('texam_link_flags luatex'),
    (err) => /Unknown module/i.test(String(err.stderr ?? err.message)),
  );
});
