import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadVersionsEnv, resolveSiglumBundleSet } from '../../scripts/lib/siglum-cache.mjs';

export const DEFAULT_DIST_DIR = path.resolve(import.meta.dirname, '../../dist');
export const DEFAULT_CACHE_DIR = path.resolve(import.meta.dirname, '../../.cache/siglum');
export const SOURCE_DATE_EPOCH = '1577836800';

export const FONTS_CONF = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/texlive/texmf-dist/fonts/opentype</dir>
  <dir>/texlive/texmf-dist/fonts/truetype</dir>
  <dir>/texlive/texmf-dist/fonts/type1</dir>
</fontconfig>
`;

const compiledModuleCache = new Map();
const factoryCache = new Map();

export function configureTexEnv(env) {
  env.TEXMFCNF = '/texlive/texmf-dist/web2c';
  env.TEXMFROOT = '/texlive';
  env.TEXMFDIST = '/texlive/texmf-dist';
  env.TEXMFVAR = '/texlive/texmf-dist/texmf-var';
  env.TEXMFSYSVAR = '/texlive/texmf-dist/texmf-var';
  env.TEXMFSYSCONFIG = '/nonexistent';
  env.TEXMFLOCAL = '/nonexistent';
  env.TEXMFHOME = '/nonexistent';
  env.TEXMFCONFIG = '/nonexistent';
  env.TEXMFAUXTREES = '';
  env.TEXMFDBS = '/texlive/texmf-dist';
  env.TEXMF = '{/texlive/texmf-dist/texmf-var,!!/texlive/texmf-dist}';
  env.TEXFORMATS =
    '.:/texlive/texmf-dist/texmf-var/web2c/{$engine,}//:!!/texlive/texmf-dist/web2c/{$engine,}//';
  env.TEXMFDOTDIR = '.';
  env.BIBINPUTS = '.:!!/texlive/texmf-dist/bibtex/bib//';
  env.BSTINPUTS = '.:!!/texlive/texmf-dist/bibtex/bst//';
  env.TEXINPUTS =
    '.:!!/texlive/texmf-dist/tex/latex//:!!/texlive/texmf-dist/tex/generic//:!!/texlive/texmf-dist/tex//';
  env.T1FONTS = '.:!!/texlive/texmf-dist/fonts/type1//';
  env.ENCFONTS = '.:!!/texlive/texmf-dist/fonts/enc//';
  env.TFMFONTS = '.:!!/texlive/texmf-dist/fonts/tfm//';
  env.VFFONTS = '.:!!/texlive/texmf-dist/fonts/vf//';
  env.OPENTYPEFONTS = '.:!!/texlive/texmf-dist/fonts/opentype//';
  env.TTFONTS = '.:!!/texlive/texmf-dist/fonts/truetype//';
  env.TEXFONTMAPS =
    '.:!!/texlive/texmf-dist/fonts/map/dvips//:!!/texlive/texmf-dist/fonts/map/pdftex//:!!/texlive/texmf-dist/texmf-var/fonts/map//';
  env.TEXPSHEADERS =
    '.:!!/texlive/texmf-dist/dvips//:!!/texlive/texmf-dist/fonts/enc//:!!/texlive/texmf-dist/fonts/type1//:!!/texlive/texmf-dist/fonts/type42//';
  env.FONTCONFIG_PATH = '/texlive';
  env.FONTCONFIG_FILE = '/texlive/fonts.conf';
  env.SOURCE_DATE_EPOCH = SOURCE_DATE_EPOCH;
  // Intentionally do NOT set ICU_DATA: xetex embeds Minimal ICU Profile statically.
}

export async function loadEngineFactory(distDir, engine) {
  const mjsPath = path.resolve(distDir, `${engine}.mjs`);
  let factory = factoryCache.get(mjsPath);
  if (factory) return factory;

  const modNs = await import(pathToFileURL(mjsPath).href);
  factory = modNs.default;
  assert.equal(typeof factory, 'function', `${engine}.mjs must export default factory function`);
  factoryCache.set(mjsPath, factory);
  return factory;
}

export async function instantiateEngine(wasmModule, factory, options) {
  const env = {};
  configureTexEnv(env);

  const moduleConfig = {
    thisProgram: options.thisProgram,
    noInitialRun: true,
    noExitRuntime: true,
    locateFile: (p) => p,
    instantiateWasm: (imports, successCallback) => {
      WebAssembly.instantiate(wasmModule, imports).then((instance) => successCallback(instance));
      return {};
    },
    print: (line) => options.onStdout?.(line),
    printErr: (line) => options.onStderr?.(line),
    preRun: [
      (mod) => {
        // Mutate Emscripten's internal ENV object in place (ENV is not in INCOMING_MODULE_JS_API).
        if (mod?.ENV) configureTexEnv(mod.ENV);
      },
    ],
  };

  const mod = await factory(moduleConfig);
  if (options.thisProgram && options.thisProgram.startsWith('/')) {
    // kpathsea calls lstat(argv[0]) to compute SELFAUTOLOC.
    ensureDir(mod.FS, path.posix.dirname(options.thisProgram));
    mod.FS.writeFile(options.thisProgram, new Uint8Array());
  }
  return mod;
}

export async function loadEngineViaDataUrl(distDir, engine, options) {
  const wasmPath = path.join(distDir, `${engine}.wasm`);
  let wasmModule = compiledModuleCache.get(wasmPath);
  if (!wasmModule) {
    wasmModule = await WebAssembly.compile(fs.readFileSync(wasmPath));
    compiledModuleCache.set(wasmPath, wasmModule);
  }
  const factory = await loadEngineFactory(distDir, engine);
  return instantiateEngine(wasmModule, factory, options);
}

export async function loadPinnedSiglumBundles(bundleNames) {
  const versions = loadVersionsEnv();
  return resolveSiglumBundleSet(
    versions.MACRO_SNAPSHOT_BASE_URL,
    bundleNames,
    DEFAULT_CACHE_DIR,
    globalThis.fetch,
    versions.MACRO_SNAPSHOT_MANIFEST_SHA256,
  );
}

export function ensureDir(emFs, dirPath) {
  if (!dirPath || dirPath === '/') return;
  const parts = dirPath.split('/').filter(Boolean);
  let cur = '';
  for (const part of parts) {
    cur += `/${part}`;
    try {
      emFs.stat(cur);
    } catch {
      emFs.mkdir(cur);
    }
  }
}

export function writeLsR(emFs, filePaths, basePath = '/texlive/texmf-dist') {
  const dirs = new Map();
  const getDir = (d) => {
    let entry = dirs.get(d);
    if (!entry) {
      entry = { files: [], subdirs: new Set() };
      dirs.set(d, entry);
    }
    return entry;
  };
  getDir(basePath);

  for (const fullPath of filePaths) {
    if (!fullPath.startsWith(`${basePath}/`)) continue;
    const slash = fullPath.lastIndexOf('/');
    const dirPath = fullPath.slice(0, slash);
    const fileName = fullPath.slice(slash + 1);
    let cur = basePath;
    for (const part of dirPath.slice(basePath.length + 1).split('/').filter(Boolean)) {
      getDir(cur).subdirs.add(part);
      cur = `${cur}/${part}`;
      getDir(cur);
    }
    getDir(dirPath).files.push(fileName);
  }

  const lines = ['% ls-R -- filename database for kpathsea; do not change this line.', ''];
  const emit = (dirPath, relPath) => {
    const entry = dirs.get(dirPath);
    if (!entry) return;
    lines.push(`${relPath}:`);
    for (const f of entry.files.sort()) lines.push(f);
    const subs = [...entry.subdirs].sort();
    for (const s of subs) lines.push(s);
    lines.push('');
    for (const s of subs) emit(`${dirPath}/${s}`, `${relPath}/${s}`);
  };
  emit(basePath, '.');
  ensureDir(emFs, basePath);
  emFs.writeFile(`${basePath}/ls-R`, lines.join('\n'));
}

export function mountBundleFiles(emFs, bundleSet, extraFiles = new Map()) {
  const allPaths = new Set();

  for (const [filePath, entry] of Object.entries(bundleSet.manifest)) {
    const bundle = entry?.bundle ? bundleSet.bundles.get(entry.bundle) : null;
    if (!bundle) continue;
    const slash = filePath.lastIndexOf('/');
    ensureDir(emFs, slash > 0 ? filePath.slice(0, slash) : '/');
    emFs.writeFile(filePath, bundle.slice(entry.start, entry.end));
    allPaths.add(filePath);
  }

  for (const [filePath, bytes] of extraFiles) {
    const slash = filePath.lastIndexOf('/');
    ensureDir(emFs, slash > 0 ? filePath.slice(0, slash) : '/');
    emFs.writeFile(filePath, bytes);
    allPaths.add(filePath);
  }

  ensureDir(emFs, '/texlive');
  emFs.writeFile('/texlive/fonts.conf', FONTS_CONF);
  writeLsR(emFs, allPaths);
}
