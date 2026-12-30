# Third-Party Notices

TeXam's own build scripts, patches, tests, benchmarks, and documentation are licensed under the [MIT License](./LICENSE).

The compiled WebAssembly release artifacts (`pdftex.wasm`, `xetex.wasm`, `xdvipdfmx.wasm`, `bibtex8.wasm`, and paired `.fmt` files) are derivative works of upstream open-source components. Source provenance (exact URLs, SHA-256 digests, and applied patches) is published in each release's `manifest.json`.

| Component | Source / Origin | License | Notes |
| --- | --- | --- | --- |
| `pdftex` | TeX Live `20260301` (`texk/web2c/pdftexdir`) | GPLv2+ | TeX Engine (`pdftex.wasm`) |
| `xpdf` | TeX Live `20260301` (`libs/xpdf`) | GPLv2 or GPLv3 | Bundled PDF embedding support |
| `xdvipdfmx` | TeX Live `20260301` (`texk/dvipdfm-x`) | GPLv2+ | Auxiliary Tool (`xdvipdfmx.wasm`) |
| `bibtex8` | TeX Live `20260301` (`texk/bibtex-x`) | GPLv2+ | Auxiliary Tool (`bibtex8.wasm`) |
| `xetex` | TeX Live `20260301` (`texk/web2c/xetexdir`) | MIT | TeX Engine (`xetex.wasm`) |
| `kpathsea` | TeX Live `20260301` (`texk/kpathsea`) | LGPLv2.1+ | TeX path searching library |
| `harfbuzz` | TeX Live `20260301` (`libs/harfbuzz`) | MIT (Old MIT) | OpenType shaping for `xetex` |
| `freetype2` | TeX Live `20260301` (`libs/freetype2`) | FTL / GPLv2 | Font rasterizer/metrics for `xetex` |
| `graphite2` | TeX Live `20260301` (`libs/graphite2`) | LGPLv2.1+ / MPL-2.0 / GPLv2+ | Smart font shaping for `xetex` |
| `teckit` | TeX Live `20260301` (`libs/teckit`) | CPL-1.0 / LGPLv2.1+ | Font encoding mapping for `xetex` |
| `libpng` | TeX Live `20260301` (`libs/libpng`) | libpng License | PNG embedding |
| `zlib-ng` (`2.3.3`) | `github.com/zlib-ng/zlib-ng` | zlib License | High-performance drop-in compression (`ZLIB_COMPAT=ON`) |
| `libpaper` | TeX Live `20260301` (`libs/libpaper`) | GPLv2 | Paper size helper for `xdvipdfmx` |
| ICU (`78.2`) | TeX Live `20260301` (`libs/icu`) | Unicode License v3 | Filtered Lean Core Unicode profile embedded statically in `xetex.wasm` |
| Fontconfig (`2.19.0`) | `gitlab.freedesktop.org/fontconfig/fontconfig` | MIT (Fontconfig) | External tarball; dynamic font lookup in `xetex.wasm` |
| Expat (`2.11.0`) | `github.com/libexpat/libexpat` | MIT | External tarball; XML config parser for Fontconfig |
| Siglum TeX Live 2026 Bundles | `SiglumProject/siglum` (`packages.siglum.org`) | MIT (tooling) / LPPL & upstream (TeX packages) | Used at format-dump and test/benchmark time as pinned Macro Snapshot |
