# Upstream Patches

All modifications to upstream TeX Live `20260301`, `fontconfig`, or `expat` sources live here as explicit, auditable unified diff files. Silent in-place `sed` edits against upstream sources are forbidden.

## Naming & Convention

- Sequential prefix: `NNNN-<component>-<short-reason>.patch` (e.g. `0001-kpathsea-emscripten.patch`).
- Format: unified diff (`diff -u`), applied from inside the extracted target root with `patch -p1`.
- Target header comment: each patch must state which source tree it targets in the first comment line (default: TeX Live `20260301` source root; `fontconfig` patches carry `# target: fontconfig`).
- `scripts/00-fetch-source.sh` applies patches in sorted filename order and fails immediately on any non-zero exit or rejected hunk.
- `scripts/05-package-dist.mjs` records all applied `.patch` filenames in `dist/manifest.json` (`provenance.patches`).
