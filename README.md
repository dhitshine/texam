# TeXam

Standalone build pipeline producing four optimized, single-threaded **TeX Live 2026** WebAssembly **Engine Modules** (`pdftex`, `xetex`, `xdvipdfmx`, `bibtex8`) and paired WASM-dumped **Format Images** (`pdflatex.fmt`, `xelatex.fmt`) for browser LaTeX workers such as `texys`.

## Key Characteristics

- **Split per-engine binaries:** `pdftex.wasm` excludes ICU, HarfBuzz, FreeType, Graphite2, Fontconfig, TECkit, and Lua.
- **No `SharedArrayBuffer` / COOP-COEP:** Runs in any plain ES module Web Worker.
- **Modern WASM baseline:** `-O3 -flto`, SIMD128, `bulk-memory`, `nontrapping-fptoint`, `sign-ext`, and Binaryen `wasm-opt -O3`.
- **Embedded Minimal ICU Profile:** `xetex.wasm` statically links a filtered Lean Core Unicode profile (`config/icu-filter.json`) — no `/texlive/icu` mount and no linear-memory `cnvalias.icu` scanning.
- **Classic Emscripten `MEMFS` ABI:** Unmangled `FS.filesystems.MEMFS` internals preserved for lazy/deferred byte-range VFS hooks.
- **POSIX `argv` convention:** Pass `thisProgram: '/bin/<progname>'` into `createModule(...)` at instantiation time, and pass only flags/filenames to `callMain(args)`.

## Distribution Layout (`dist/`)

```text
dist/
  manifest.json
  pdftex.{wasm,wasm.br,wasm.gz,mjs}
  xetex.{wasm,wasm.br,wasm.gz,mjs}
  xdvipdfmx.{wasm,wasm.br,wasm.gz,mjs}
  bibtex8.{wasm,wasm.br,wasm.gz,mjs}
  formats/
    pdflatex.{fmt,fmt.br,fmt.gz}
    xelatex.{fmt,fmt.br,fmt.gz}
```

## Local Development (Low Disk Usage)

Unit tests and Node.js tooling require **zero npm dependencies** (Node.js >=22):

```bash
npm run test:unit
```

Build a single Engine Module via Docker with aggressive intermediate cleanup:

```bash
docker build --target pdftex --build-arg CLEAN_INTERMEDIATES=1 -t texam-pdftex .
```

Dump Format Images against a local or Siglum Macro Snapshot:

```bash
node scripts/04-dump-formats.mjs --dist dist
node scripts/05-package-dist.mjs --dist dist --release v0.1.0-tl2026.20260301
npm run test:contract
node bench/run-bench.mjs --dist dist --enforce-gate
```

## Benchmark (TeXam vs BusyTeX)

Measured on `v0.1.0-tl2026.20260301` — 5 measured runs (after 1 warmup) on Node.js V8 (`ubuntu-latest`):

### Wire Size

| Target | Raw | Gzip (lvl 9) | Brotli (lvl 11) |
| --- | ---: | ---: | ---: |
| BusyTeX (monolith) | 30.79 MiB | 12.61 MiB | 8.18 MiB |
| TeXam `pdftex` | 1.88 MiB | 0.63 MiB | 0.48 MiB |
| TeXam `xetex + xdvipdfmx` | 6.25 MiB | 2.17 MiB | 1.58 MiB |

### Cold Start (`WebAssembly.compile` + instantiate)

| Target | Median |
| --- | ---: |
| BusyTeX (monolith) | 29.1 ms |
| TeXam `pdftex` | 5.0 ms |
| TeXam `xetex + xdvipdfmx` | 11.9 ms |

### Compilation Speed (Pure `callMain()` vs E2E Multi-Pass)

| Corpus | BusyTeX Pure | TeXam Pure | BusyTeX E2E Multi-Pass | TeXam E2E Multi-Pass | Speedup (E2E) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `corpus-a-article` (pdfLaTeX Article) | 157.9 ms | 139.9 ms | 291.5 ms | 245.4 ms | 1.19x |
| `corpus-b-heavy-paper` (pdfLaTeX Multi-Pass + BibTeX8) | 859.6 ms | 740.0 ms | 1345.9 ms | 1160.2 ms | 1.16x |
| `corpus-c-xelatex-unicode` (XeLaTeX + xdvipdfmx) | 264.4 ms | 236.2 ms | 479.4 ms | 443.6 ms | 1.08x |

## CI & Releases

- `.github/workflows/build.yml` runs unit tests, builds shared sources/native tools/core libs once, fans out `bibtex8`, `xdvipdfmx`, `pdftex`, and `xetex` in parallel, then dumps formats, packages `dist/`, runs contract tests, and enforces the BusyTeX benchmark gate.
- Tagging `vX.Y.Z-tl2026.YYYYMMDD` triggers `.github/workflows/release.yml` to publish an immutable GitHub Release with `texam-<tag>.tar.gz`, individual assets, `manifest.json`, and `THIRD_PARTY_NOTICES.md`.

## License

TeXam's own scripts, patches, tests, and benchmarks are licensed under [MIT](./LICENSE). Compiled TeX Live 2026 WASM binaries are governed by upstream licenses documented in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
