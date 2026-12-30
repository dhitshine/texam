# TeXam

Standalone build pipeline producing four optimized, single-threaded **TeX Live 2026** WebAssembly **Engine Modules** (`pdftex`, `xetex`, `xdvipdfmx`, `bibtex8`) and paired WASM-dumped **Format Images** (`pdflatex.fmt`, `xelatex.fmt`) for browser LaTeX workers such as `texys`.

## Key Characteristics

- **Split per-engine binaries:** `pdftex.wasm` excludes ICU, HarfBuzz, FreeType, Graphite2, Fontconfig, TECkit, and Lua.
- **No `SharedArrayBuffer` / COOP-COEP:** Runs in any plain ES module Web Worker.
- **Modern WASM baseline:** `-O3 -flto`, SIMD128, `bulk-memory`, `nontrapping-fptoint`, `sign-ext`, `tail-call`, `extended-const`, `zlib-ng` (`ZLIB_COMPAT=ON`), and Binaryen `wasm-opt -O3 --converge`.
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

Measured in GitHub Actions (`ubuntu-latest`, Node.js V8) — 5 measured runs (after 1 warmup) with standard relative `ls-R` + strict `!!` `TEXMF` lookup applied equally to both sides:

### Wire Size

| Target | Raw | Gzip (lvl 9) | Brotli (lvl 11) | vs BusyTeX (Brotli) |
| --- | ---: | ---: | ---: | ---: |
| BusyTeX (monolith) | 30.79 MiB | 12.61 MiB | 8.18 MiB | 1.0x |
| TeXam `pdftex` | 1.89 MiB | 0.64 MiB | 0.49 MiB | **16.8x smaller** |
| TeXam `xetex + xdvipdfmx` | 6.28 MiB | 2.19 MiB | 1.59 MiB | **5.1x smaller** |
| TeXam `xdvipdfmx` | 0.99 MiB | 0.40 MiB | 0.31 MiB | **26.1x smaller** |
| TeXam `bibtex8` | 0.29 MiB | 0.09 MiB | 0.07 MiB | **113.4x smaller** |

### Cold Start (`WebAssembly.compile` + instantiate)

| Target | Median | Speedup |
| --- | ---: | ---: |
| BusyTeX (monolith) | 37.3 ms | 1.00x |
| TeXam `pdftex` | 5.8 ms | **6.47x** |
| TeXam `xetex + xdvipdfmx` | 14.1 ms | **2.65x** |
| TeXam `xdvipdfmx` | 5.0 ms | **7.39x** |
| TeXam `bibtex8` | 2.0 ms | **18.73x** |

### Time-to-First-PDF (Download Brotli + Cold Start + `corpus-a` Compile)

| Network Profile | BusyTeX (monolith) | TeXam `pdftex` | Speedup |
| --- | ---: | ---: | ---: |
| Slow 4G (3 Mbps) | 23,183.0 ms | 1,626.4 ms | **14.25x** |
| Fast 4G (10 Mbps) | 7,181.1 ms | 672.3 ms | **10.68x** |
| Wi-Fi (50 Mbps) | 1,694.7 ms | 345.2 ms | **4.91x** |

### Memory Footprint (Isolated Process Delta RSS)

| Target | 1 Instance (Delta RSS) | 4 Concurrent Instances (Delta RSS) | Memory Reduction (4x) |
| --- | ---: | ---: | ---: |
| BusyTeX (monolith) | 92.75 MiB | 166.45 MiB | 1.0x |
| TeXam `pdftex` | 8.06 MiB | 9.81 MiB | **17.0x lower** |
| TeXam `xetex` | 17.38 MiB | 25.50 MiB | **6.5x lower** |
| TeXam `xdvipdfmx` | 5.54 MiB | 6.70 MiB | **24.9x lower** |
| TeXam `bibtex8` | 3.26 MiB | 5.05 MiB | **33.0x lower** |

### Compilation Speed (Pure `callMain()` vs E2E Multi-Pass)

| Corpus | BusyTeX Pure | TeXam Pure | BusyTeX E2E Multi-Pass | TeXam E2E Multi-Pass | Speedup (E2E) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `corpus-a-article` (pdfLaTeX Article) | 117.9 ms | 100.2 ms | 285.9 ms | 257.7 ms | **1.11x** |
| `corpus-b-heavy-paper` (pdfLaTeX Multi-Pass + BibTeX8) | 639.2 ms | 567.3 ms | 1,259.7 ms | 1,147.1 ms | **1.10x** |
| `corpus-c-xelatex-unicode` (XeLaTeX + xdvipdfmx) | 315.7 ms | 268.2 ms | 589.2 ms | 533.0 ms | **1.11x** |
| `corpus-d-heavy-multipage` (pdfLaTeX 30-Section Heavy Report) | 339.2 ms | 299.5 ms | 494.7 ms | 435.0 ms | **1.14x** |

> **Runtime tip for embedders:** Using standard relative `./:` `ls-R` entries with strict `!!` `TEXMF` prefixes avoids thousands of MEMFS `readdir()` syscalls (~1.9x faster `pdflatex`), and persisting `/tmp/fontconfig-cache` across runs avoids re-scanning OTF/Type1 fonts (~1.7x faster `xelatex`).

## CI & Releases

- `.github/workflows/build.yml` runs unit tests, builds shared sources/native tools/core libs once, fans out `bibtex8`, `xdvipdfmx`, `pdftex`, and `xetex` in parallel, then dumps formats, packages `dist/`, runs contract tests, and enforces the BusyTeX benchmark gate.
- Tagging `vX.Y.Z-tl2026.YYYYMMDD` triggers `.github/workflows/release.yml` to publish an immutable GitHub Release with `texam-<tag>.tar.gz`, individual assets, `manifest.json`, and `THIRD_PARTY_NOTICES.md`.

## License

TeXam's own scripts, patches, tests, and benchmarks are licensed under [MIT](./LICENSE). Compiled TeX Live 2026 WASM binaries are governed by upstream licenses documented in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
