#!/usr/bin/env node
/**
 * Isolated subprocess helper invoked by bench/run-bench.mjs to measure true
 * per-engine OS RSS delta and ArrayBuffer footprint without cross-engine noise.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { fetchWithCache, loadVersionsEnv } from '../scripts/lib/siglum-cache.mjs';
import {
  DEFAULT_CACHE_DIR,
  configureTexEnv,
  loadEngineFactory,
} from '../tests/helpers/engine-loader.mjs';

async function loadBusyFactory(jsBytes) {
  const req = createRequire(import.meta.url);
  const code = new TextDecoder().decode(jsBytes);
  const fn = new Function(
    'require',
    '__filename',
    '__dirname',
    'self',
    'globalThis',
    'module',
    'exports',
    `${code}\n;return (typeof busytex==='function'?busytex:(module&&typeof module.exports==='function'?module.exports:(exports&&typeof exports.default==='function'?exports.default:null)));`,
  );
  const fakeModule = { exports: {} };
  return fn(req, '/busytex.js', '/', globalThis, globalThis, fakeModule, fakeModule.exports);
}

async function main() {
  const [distDir, side, countStr] = process.argv.slice(2);
  const count = Number(countStr || '1');
  const versions = loadVersionsEnv();

  const baseRss = process.memoryUsage().rss;
  let peakRss = baseRss;
  const sample = () => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  };

  const t0 = performance.now();
  let wasmBytes;
  let factory;
  let prog;
  if (side === 'busytex') {
    wasmBytes = await fetchWithCache(
      versions.BUSYTEX_BASELINE_WASM_URL,
      DEFAULT_CACHE_DIR,
      globalThis.fetch,
      versions.BUSYTEX_BASELINE_WASM_SHA256,
    );
    const jsBytes = await fetchWithCache(
      versions.BUSYTEX_BASELINE_JS_URL,
      DEFAULT_CACHE_DIR,
      globalThis.fetch,
      versions.BUSYTEX_BASELINE_JS_SHA256,
    );
    factory = await loadBusyFactory(jsBytes);
    prog = '/bin/pdflatex';
  } else {
    wasmBytes = fs.readFileSync(path.join(distDir, `${side}.wasm`));
    factory = await loadEngineFactory(distDir, side);
    prog = `/bin/${side === 'pdftex' ? 'pdflatex' : side === 'xetex' ? 'xelatex' : side}`;
  }

  const wasmModule = await WebAssembly.compile(wasmBytes);
  const liveInstances = [];
  for (let i = 0; i < count; i += 1) {
    const mod = await factory({
      thisProgram: prog,
      noInitialRun: true,
      noExitRuntime: true,
      locateFile: (p) => p,
      instantiateWasm: (imports, cb) => {
        WebAssembly.instantiate(wasmModule, imports).then(cb);
        return {};
      },
      print: () => {},
      printErr: () => {},
      preRun: [
        (m) => {
          if (m?.ENV) configureTexEnv(m.ENV);
        },
      ],
    });
    liveInstances.push(mod);
    sample();
  }
  const coldProcessMs = performance.now() - t0;
  const after = process.memoryUsage();
  // Retain liveInstances reference until after memory snapshot.
  if (liveInstances.length !== count) throw new Error('unexpected instance count');

  process.stdout.write(
    JSON.stringify({
      side,
      count,
      deltaRssBytes: Math.max(0, peakRss - baseRss),
      peakRssBytes: peakRss,
      arrayBuffersBytes: after.arrayBuffers,
      coldProcessMs,
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
