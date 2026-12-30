#!/usr/bin/env node
/**
 * Deterministic Node.js (V8) head-to-head benchmark comparing TeXam split Engine Modules
 * against Siglum's BusyTeX monolith across three LaTeX corpora.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

import { compressBuffer } from '../scripts/lib/manifest-builder.mjs';
import { fetchWithCache, loadVersionsEnv } from '../scripts/lib/siglum-cache.mjs';
import {
  DEFAULT_CACHE_DIR,
  DEFAULT_DIST_DIR,
  configureTexEnv,
  ensureDir,
  instantiateEngine,
  loadEngineFactory,
  loadPinnedSiglumBundles,
  mountBundleFiles,
} from '../tests/helpers/engine-loader.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CORPORA_DIR = path.join(REPO_ROOT, 'bench/corpora');
const FIXTURES_DIR = path.join(REPO_ROOT, 'tests/fixtures');

export function computeMedian(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('Cannot compute median of empty sample list');
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function evaluateAcceptanceGate(report, options = {}) {
  const tolerance = options.tolerance ?? 1.0;
  const failures = [];

  if (!(report.wireSize.pdftex.brotliBytes < report.wireSize.busytex.brotliBytes)) {
    failures.push(
      `pdftex brotli size (${report.wireSize.pdftex.brotliBytes} B) is not smaller than busytex (${report.wireSize.busytex.brotliBytes} B)`,
    );
  }
  if (!(report.wireSize.pdftex.gzipBytes < report.wireSize.busytex.gzipBytes)) {
    failures.push(
      `pdftex gzip size (${report.wireSize.pdftex.gzipBytes} B) is not smaller than busytex (${report.wireSize.busytex.gzipBytes} B)`,
    );
  }
  if (report.coldStart.pdftexMs > report.coldStart.busytexMs * tolerance) {
    failures.push(
      `pdftex cold start (${report.coldStart.pdftexMs.toFixed(1)} ms) exceeded busytex (${report.coldStart.busytexMs.toFixed(1)} ms * ${tolerance})`,
    );
  }
  if (report.coldStart.xetexPlusXdvipdfmxMs > report.coldStart.busytexMs * tolerance) {
    failures.push(
      `xetex+xdvipdfmx cold start (${report.coldStart.xetexPlusXdvipdfmxMs.toFixed(1)} ms) exceeded busytex (${report.coldStart.busytexMs.toFixed(1)} ms * ${tolerance})`,
    );
  }

  for (const corpus of report.corpora) {
    if (corpus.texam.e2eMultiPassMs > corpus.busytex.e2eMultiPassMs * tolerance) {
      failures.push(
        `${corpus.id} e2e multi-pass (${corpus.texam.e2eMultiPassMs.toFixed(1)} ms) regressed vs busytex (${corpus.busytex.e2eMultiPassMs.toFixed(1)} ms * ${tolerance})`,
      );
    }
  }

  return { passed: failures.length === 0, failures };
}

function fmtBytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function fmtMs(ms) {
  return `${ms.toFixed(1)} ms`;
}

export function formatMarkdownReport(report) {
  const lines = [
    `## TeXam vs BusyTeX Benchmark (${report.release})`,
    '',
    `Runs: ${report.runs} measured (after ${report.warmup} warmup) — Node.js V8`,
    '',
    '### Wire Size',
    '',
    '| Target | Raw | Gzip (lvl 9) | Brotli (lvl 11) |',
    '| --- | ---: | ---: | ---: |',
    `| BusyTeX (monolith) | ${fmtBytes(report.wireSize.busytex.rawBytes)} | ${fmtBytes(report.wireSize.busytex.gzipBytes)} | ${fmtBytes(report.wireSize.busytex.brotliBytes)} |`,
    `| TeXam \`pdftex\` | ${fmtBytes(report.wireSize.pdftex.rawBytes)} | ${fmtBytes(report.wireSize.pdftex.gzipBytes)} | ${fmtBytes(report.wireSize.pdftex.brotliBytes)} |`,
    `| TeXam \`xetex + xdvipdfmx\` | ${fmtBytes(report.wireSize.xetexPlusXdvipdfmx.rawBytes)} | ${fmtBytes(report.wireSize.xetexPlusXdvipdfmx.gzipBytes)} | ${fmtBytes(report.wireSize.xetexPlusXdvipdfmx.brotliBytes)} |`,
    '',
    '### Cold Start (`WebAssembly.compile` + instantiate)',
    '',
    '| Target | Median |',
    '| --- | ---: |',
    `| BusyTeX (monolith) | ${fmtMs(report.coldStart.busytexMs)} |`,
    `| TeXam \`pdftex\` | ${fmtMs(report.coldStart.pdftexMs)} |`,
    `| TeXam \`xetex + xdvipdfmx\` | ${fmtMs(report.coldStart.xetexPlusXdvipdfmxMs)} |`,
    '',
    '### Compilation Speed (Pure `callMain()` vs E2E Multi-Pass)',
    '',
    '| Corpus | BusyTeX Pure | TeXam Pure | BusyTeX E2E Multi-Pass | TeXam E2E Multi-Pass | Speedup (E2E) |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const c of report.corpora) {
    const speedup = c.busytex.e2eMultiPassMs / c.texam.e2eMultiPassMs;
    lines.push(
      `| \`${c.id}\` (${c.label}) | ${fmtMs(c.busytex.pureCallMainMs)} | ${fmtMs(c.texam.pureCallMainMs)} | ${fmtMs(c.busytex.e2eMultiPassMs)} | ${fmtMs(c.texam.e2eMultiPassMs)} | ${speedup.toFixed(2)}x |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = {
    distDir: DEFAULT_DIST_DIR,
    runs: 5,
    warmup: 1,
    tolerance: 1.0,
    outJson: '',
    outMd: '',
    enforceGate: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dist') args.distDir = path.resolve(argv[++i]);
    else if (a === '--runs') args.runs = Number(argv[++i]);
    else if (a === '--warmup') args.warmup = Number(argv[++i]);
    else if (a === '--tolerance') args.tolerance = Number(argv[++i]);
    else if (a === '--out-json') args.outJson = path.resolve(argv[++i]);
    else if (a === '--out-md') args.outMd = path.resolve(argv[++i]);
    else if (a === '--enforce-gate') args.enforceGate = true;
    else throw new Error(`Unknown flag: ${a}`);
  }
  return args;
}

async function createBusyTeXInstance(wasmModule, factory, onLog, options = {}) {
  const prog = options.thisProgram ?? '/bin/busytex';
  const extraEnv = options.extraEnv ?? {};
  const cfg = {
    thisProgram: prog,
    noInitialRun: true,
    noExitRuntime: true,
    locateFile: (p) => p,
    instantiateWasm: (imports, cb) => {
      WebAssembly.instantiate(wasmModule, imports).then((inst) => cb(inst));
      return {};
    },
    print: (line) => onLog?.(line),
    printErr: (line) => onLog?.(line),
    preRun: [
      (mod) => {
        if (mod?.ENV) {
          configureTexEnv(mod.ENV);
          Object.assign(mod.ENV, extraEnv);
        }
      },
    ],
  };
  const mod = await factory(cfg);
  ensureDir(mod.FS, path.posix.dirname(prog));
  mod.FS.writeFile(prog, new Uint8Array());
  return mod;
}

function extractBusyTeXCnvAlias(busyWasmBytes) {
  const buf = Buffer.from(busyWasmBytes);
  const cval = buf.indexOf('CvAl');
  if (cval < 12) return null;
  const start = cval - 12;
  const nextMagic = buf.indexOf(Buffer.from([0x20, 0x00, 0xda, 0x27]), start + 32);
  const end = nextMagic > start ? nextMagic : Math.min(buf.byteLength, start + 131072);
  return new Uint8Array(buf.subarray(start, end));
}

async function loadBusyTeXFactoryFromBytes(jsBytes) {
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
  const factory = fn(req, '/busytex.js', '/', globalThis, globalThis, fakeModule, fakeModule.exports);
  if (typeof factory !== 'function') {
    throw new Error('Could not resolve busytex factory from baseline JS');
  }
  return factory;
}

async function measureColdStart(fn, runs, warmup) {
  const samples = [];
  for (let i = 0; i < warmup + runs; i += 1) {
    const t0 = performance.now();
    await fn();
    const dt = performance.now() - t0;
    if (i >= warmup) samples.push(dt);
  }
  return computeMedian(samples);
}

async function runCorpusBenchmark({
  spec,
  bundleSet,
  fmtBytesMap,
  busyWasm,
  busyFactory,
  busyCnvAlias,
  texamModules,
  texamFactories,
  runs,
  warmup,
}) {
  const texBytes = new Uint8Array(fs.readFileSync(path.join(CORPORA_DIR, spec.dir, 'main.tex')));
  const extraWorkFiles = new Map([['/work/main.tex', texBytes]]);
  if (spec.extraFiles) {
    for (const [dest, src] of spec.extraFiles) {
      extraWorkFiles.set(dest, new Uint8Array(fs.readFileSync(src)));
    }
  }

  const runSide = async (side) => {
    const pureSamples = [];
    const e2eSamples = [];

    for (let iter = 0; iter < warmup + runs; iter += 1) {
      let pureMs = 0;
      const e2eStart = performance.now();
      const carriedAux = new Map();

      for (const pass of spec.passes) {
        const passLogs = [];
        const needsBusyIcu = side === 'busytex' && pass.prog === 'xelatex' && busyCnvAlias;
        const mod =
          side === 'busytex'
            ? await createBusyTeXInstance(busyWasm, busyFactory, (l) => passLogs.push(l), {
                thisProgram: `/bin/${pass.prog}`,
                extraEnv: needsBusyIcu ? { ICU_DATA: '/texlive/icu' } : {},
              })
            : await instantiateEngine(texamModules[pass.engine], texamFactories[pass.engine], {
                thisProgram: `/bin/${pass.prog}`,
                onStdout: (l) => passLogs.push(l),
                onStderr: (l) => passLogs.push(l),
              });

        const fmtExtras = new Map();
        if (side === 'texam' && pass.fmtMount && fmtBytesMap.has(pass.fmtKey)) {
          fmtExtras.set(pass.fmtMount, fmtBytesMap.get(pass.fmtKey));
        }
        mountBundleFiles(mod.FS, bundleSet, fmtExtras);
        if (needsBusyIcu) {
          // BusyTeX monolith requires cnvalias.icu on disk; TeXam embeds ICU natively without /texlive/icu.
          ensureDir(mod.FS, '/texlive/icu/icudt78l');
          mod.FS.writeFile('/texlive/icu/icudt78l/cnvalias.icu', busyCnvAlias);
          mod.FS.writeFile('/texlive/icu/cnvalias.icu', busyCnvAlias);
        }
        ensureDir(mod.FS, '/work');
        for (const [dest, data] of extraWorkFiles) mod.FS.writeFile(dest, data);
        for (const [dest, data] of carriedAux) mod.FS.writeFile(dest, data);
        mod.FS.chdir('/work');

        const busyArgs = pass.fmtKey ? [`-fmt=${pass.fmtKey}`, ...pass.args] : [...pass.args];
        const argv = side === 'busytex' ? [pass.prog, ...busyArgs] : [...pass.args];
        const t0 = performance.now();
        const rc = mod.callMain(argv);
        mod._flush_streams?.();
        pureMs += performance.now() - t0;

        if (rc !== 0) {
          throw new Error(
            `${side} ${spec.id} pass ${pass.prog} failed with exit ${rc}:\n${passLogs.slice(-30).join('\n')}`,
          );
        }
        for (const ext of ['.aux', '.bbl', '.toc', '.out', '.xdv']) {
          const p = `/work/main${ext}`;
          if (mod.FS.analyzePath(p).exists) {
            carriedAux.set(p, mod.FS.readFile(p));
          }
        }
      }

      const e2eMs = performance.now() - e2eStart;
      if (iter >= warmup) {
        pureSamples.push(pureMs);
        e2eSamples.push(e2eMs);
      }
    }

    return {
      pureCallMainMs: computeMedian(pureSamples),
      e2eMultiPassMs: computeMedian(e2eSamples),
    };
  };

  return {
    id: spec.id,
    label: spec.label,
    busytex: await runSide('busytex'),
    texam: await runSide('texam'),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const versions = loadVersionsEnv();
  const manifest = JSON.parse(fs.readFileSync(path.join(args.distDir, 'manifest.json'), 'utf8'));

  const busyWasmBytes = await fetchWithCache(
    versions.BUSYTEX_BASELINE_WASM_URL,
    DEFAULT_CACHE_DIR,
    globalThis.fetch,
    versions.BUSYTEX_BASELINE_WASM_SHA256,
  );
  const busyJsBytes = await fetchWithCache(
    versions.BUSYTEX_BASELINE_JS_URL,
    DEFAULT_CACHE_DIR,
    globalThis.fetch,
    versions.BUSYTEX_BASELINE_JS_SHA256,
  );
  const busyComp = compressBuffer(busyWasmBytes);
  const busyCnvAlias = extractBusyTeXCnvAlias(busyWasmBytes);
  const busyFactory = await loadBusyTeXFactoryFromBytes(busyJsBytes);
  const busyWasm = await WebAssembly.compile(busyWasmBytes);

  const wireSize = {
    busytex: {
      rawBytes: busyWasmBytes.byteLength,
      gzipBytes: busyComp.gzip.byteLength,
      brotliBytes: busyComp.brotli.byteLength,
    },
    pdftex: {
      rawBytes: manifest.modules.pdftex.wasm.bytes,
      gzipBytes: manifest.modules.pdftex.wasm.gzipBytes,
      brotliBytes: manifest.modules.pdftex.wasm.brotliBytes,
    },
    xetexPlusXdvipdfmx: {
      rawBytes: manifest.modules.xetex.wasm.bytes + manifest.modules.xdvipdfmx.wasm.bytes,
      gzipBytes: manifest.modules.xetex.wasm.gzipBytes + manifest.modules.xdvipdfmx.wasm.gzipBytes,
      brotliBytes: manifest.modules.xetex.wasm.brotliBytes + manifest.modules.xdvipdfmx.wasm.brotliBytes,
    },
  };

  const pdftexWasmBytes = fs.readFileSync(path.join(args.distDir, 'pdftex.wasm'));
  const xetexWasmBytes = fs.readFileSync(path.join(args.distDir, 'xetex.wasm'));
  const dpxWasmBytes = fs.readFileSync(path.join(args.distDir, 'xdvipdfmx.wasm'));
  const bibWasmBytes = fs.readFileSync(path.join(args.distDir, 'bibtex8.wasm'));

  // Pre-load all ES module factories outside timed loops for apples-to-apples comparison vs busyFactory.
  const texamFactories = {
    pdftex: await loadEngineFactory(args.distDir, 'pdftex'),
    xetex: await loadEngineFactory(args.distDir, 'xetex'),
    xdvipdfmx: await loadEngineFactory(args.distDir, 'xdvipdfmx'),
    bibtex8: await loadEngineFactory(args.distDir, 'bibtex8'),
  };

  const coldStart = {
    busytexMs: await measureColdStart(
      async () => {
        const mod = await WebAssembly.compile(busyWasmBytes);
        await createBusyTeXInstance(mod, busyFactory);
      },
      args.runs,
      args.warmup,
    ),
    pdftexMs: await measureColdStart(
      async () => {
        const mod = await WebAssembly.compile(pdftexWasmBytes);
        await instantiateEngine(mod, texamFactories.pdftex, { thisProgram: '/bin/pdflatex' });
      },
      args.runs,
      args.warmup,
    ),
    xetexPlusXdvipdfmxMs: await measureColdStart(
      async () => {
        const [xeMod, dpxMod] = await Promise.all([
          WebAssembly.compile(xetexWasmBytes),
          WebAssembly.compile(dpxWasmBytes),
        ]);
        await instantiateEngine(xeMod, texamFactories.xetex, { thisProgram: '/bin/xelatex' });
        await instantiateEngine(dpxMod, texamFactories.xdvipdfmx, { thisProgram: '/bin/xdvipdfmx' });
      },
      args.runs,
      args.warmup,
    ),
  };

  const texamModules = {
    pdftex: await WebAssembly.compile(pdftexWasmBytes),
    xetex: await WebAssembly.compile(xetexWasmBytes),
    xdvipdfmx: await WebAssembly.compile(dpxWasmBytes),
    bibtex8: await WebAssembly.compile(bibWasmBytes),
  };

  const fmtBytesMap = new Map([
    ['pdflatex', new Uint8Array(fs.readFileSync(path.join(args.distDir, 'formats/pdflatex.fmt')))],
    ['xelatex', new Uint8Array(fs.readFileSync(path.join(args.distDir, 'formats/xelatex.fmt')))],
  ]);

  const pdfBundles = await loadPinnedSiglumBundles([
    'core',
    'l3',
    'amsmath',
    'graphics',
    'hyperref',
    'tex-generic',
    'tex-latex-misc',
    'utils',
    'extra',
    'bibtex',
    'fmt-pdflatex',
    'fonts-cm',
    'fonts-misc',
    'fonts-lm-tfm',
    'fonts-lm-type1',
    'dvips',
    'extra-maps',
  ]);
  const xeBundles = await loadPinnedSiglumBundles([
    'core',
    'l3',
    'amsmath',
    'fmt-xelatex',
    'fonts-lm-otf',
    'fonts-lm-tfm',
    'fonts-cm',
    'fonts-misc',
    'dvips',
    'extra-maps',
    'extra-xetex-lang',
    'tex-xelatex',
    'tex-xetex',
  ]);

  const pdfPass = {
    engine: 'pdftex',
    prog: 'pdflatex',
    fmtKey: 'pdflatex',
    fmtMount: '/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex.fmt',
    args: ['--no-shell-escape', '--interaction=nonstopmode', '--halt-on-error', 'main.tex'],
  };
  const bibPass = { engine: 'bibtex8', prog: 'bibtex8', args: ['--8bit', 'main'] };
  const xePass = {
    engine: 'xetex',
    prog: 'xelatex',
    fmtKey: 'xelatex',
    fmtMount: '/texlive/texmf-dist/texmf-var/web2c/xetex/xelatex.fmt',
    args: ['--no-shell-escape', '--interaction=nonstopmode', '--halt-on-error', '--no-pdf', 'main.tex'],
  };
  const dpxPass = { engine: 'xdvipdfmx', prog: 'xdvipdfmx', args: ['-o', 'main.pdf', 'main.xdv'] };

  const specs = [
    {
      id: 'corpus-a-article',
      label: 'pdfLaTeX Article',
      dir: 'corpus-a-article',
      bundles: pdfBundles,
      extraFiles: [
        ['/work/sample.png', path.join(FIXTURES_DIR, 'sample.png')],
        ['/work/sample.pdf', path.join(FIXTURES_DIR, 'sample.pdf')],
      ],
      passes: [pdfPass],
    },
    {
      id: 'corpus-b-heavy-paper',
      label: 'pdfLaTeX Multi-Pass + BibTeX8',
      dir: 'corpus-b-heavy-paper',
      bundles: pdfBundles,
      extraFiles: [['/work/refs.bib', path.join(CORPORA_DIR, 'corpus-b-heavy-paper/refs.bib')]],
      passes: [pdfPass, bibPass, pdfPass, pdfPass],
    },
    {
      id: 'corpus-c-xelatex-unicode',
      label: 'XeLaTeX + xdvipdfmx',
      dir: 'corpus-c-xelatex-unicode',
      bundles: xeBundles,
      passes: [xePass, dpxPass],
    },
  ];

  const corpora = [];
  for (const spec of specs) {
    corpora.push(
      await runCorpusBenchmark({
        spec,
        bundleSet: spec.bundles,
        fmtBytesMap,
        busyWasm,
        busyFactory,
        busyCnvAlias,
        texamModules,
        texamFactories,
        runs: args.runs,
        warmup: args.warmup,
      }),
    );
  }

  const report = {
    release: manifest.release,
    runs: args.runs,
    warmup: args.warmup,
    wireSize,
    coldStart,
    corpora,
  };
  const markdown = formatMarkdownReport(report);
  console.log(markdown);

  if (args.outJson) {
    fs.mkdirSync(path.dirname(args.outJson), { recursive: true });
    fs.writeFileSync(args.outJson, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (args.outMd) {
    fs.mkdirSync(path.dirname(args.outMd), { recursive: true });
    fs.writeFileSync(args.outMd, markdown);
  }

  if (args.enforceGate) {
    const gate = evaluateAcceptanceGate(report, { tolerance: args.tolerance });
    if (!gate.passed) {
      console.error('Acceptance gate FAILED:');
      for (const f of gate.failures) console.error(`  - ${f}`);
      process.exit(1);
    }
    console.log('Acceptance gate PASSED.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
