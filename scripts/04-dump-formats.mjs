#!/usr/bin/env node
/**
 * Stage 4: Dump Format Images (pdflatex.fmt, xelatex.fmt) using TeXam's own
 * compiled WASM TeX Engines against a layered, parameterized Macro Snapshot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { filterLanguageDat, loadMacroSnapshot } from './lib/macro-snapshot.mjs';
import { loadVersionsEnv } from './lib/siglum-cache.mjs';

const FONTS_CONF = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/texlive/texmf-dist/fonts/opentype</dir>
  <dir>/texlive/texmf-dist/fonts/truetype</dir>
  <dir>/texlive/texmf-dist/fonts/type1</dir>
</fontconfig>
`;

function parseArgs(argv) {
  const args = {
    distDir: 'dist',
    macroSnapshots: [],
    texmfCnfPath: undefined,
    languageDatPath: undefined,
    languageDefPath: undefined,
    cacheDir: path.resolve(import.meta.dirname, '../.cache/siglum'),
    skipSmoke: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dist') args.distDir = argv[++i];
    else if (arg === '--macro-snapshot') args.macroSnapshots.push(argv[++i]);
    else if (arg === '--texmf-cnf') args.texmfCnfPath = argv[++i];
    else if (arg === '--language-dat') args.languageDatPath = argv[++i];
    else if (arg === '--language-def') args.languageDefPath = argv[++i];
    else if (arg === '--cache-dir') args.cacheDir = argv[++i];
    else if (arg === '--skip-smoke') args.skipSmoke = true;
    else throw new Error(`Unknown flag: ${arg}`);
  }
  return args;
}

function buildTexEnv() {
  return {
    TEXMFCNF: '/texlive/texmf-dist/web2c',
    TEXMFROOT: '/texlive',
    TEXMFDIST: '/texlive/texmf-dist',
    TEXMFVAR: '/texlive/texmf-dist/texmf-var',
    TEXMFSYSVAR: '/texlive/texmf-dist/texmf-var',
    TEXMFSYSCONFIG: '/nonexistent',
    TEXMFLOCAL: '/nonexistent',
    TEXMFHOME: '/nonexistent',
    TEXMFCONFIG: '/nonexistent',
    TEXMFAUXTREES: '',
    TEXMFDBS: '/texlive/texmf-dist',
    TEXMF: '{/texlive/texmf-dist/texmf-var,!!/texlive/texmf-dist}',
    TEXFORMATS: '.:/texlive/texmf-dist/texmf-var/web2c/{$engine,}//:!!/texlive/texmf-dist/web2c/{$engine,}//',
    TEXMFDOTDIR: '.',
    TEXINPUTS: '.:!!/texlive/texmf-dist/tex/latex//:!!/texlive/texmf-dist/tex/generic//:!!/texlive/texmf-dist/tex//',
    T1FONTS: '.:!!/texlive/texmf-dist/fonts/type1//',
    ENCFONTS: '.:!!/texlive/texmf-dist/fonts/enc//',
    TFMFONTS: '.:!!/texlive/texmf-dist/fonts/tfm//',
    VFFONTS: '.:!!/texlive/texmf-dist/fonts/vf//',
    OPENTYPEFONTS: '.:!!/texlive/texmf-dist/fonts/opentype//',
    TTFONTS: '.:!!/texlive/texmf-dist/fonts/truetype//',
    TEXFONTMAPS: '.:!!/texlive/texmf-dist/fonts/map/dvips//:!!/texlive/texmf-dist/fonts/map/pdftex//:!!/texlive/texmf-dist/texmf-var/fonts/map//',
    TEXPSHEADERS: '.:!!/texlive/texmf-dist/dvips//:!!/texlive/texmf-dist/fonts/enc//:!!/texlive/texmf-dist/fonts/type1//:!!/texlive/texmf-dist/fonts/type42//',
    FONTCONFIG_PATH: '/texlive',
    FONTCONFIG_FILE: '/texlive/fonts.conf',
    SOURCE_DATE_EPOCH: '1577836800',
  };
}

function ensureDir(emFs, dirPath) {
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

function mountSnapshotFiles(emFs, files) {
  for (const [destPath, bytes] of files) {
    const slash = destPath.lastIndexOf('/');
    ensureDir(emFs, slash > 0 ? destPath.slice(0, slash) : '/');
    emFs.writeFile(destPath, bytes);
  }
}

function generateLsR(emFs, files, basePath = '/texlive/texmf-dist') {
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

  for (const fullPath of files.keys()) {
    if (!fullPath.startsWith(`${basePath}/`)) continue;
    const slash = fullPath.lastIndexOf('/');
    const dirPath = fullPath.slice(0, slash);
    const fileName = fullPath.slice(slash + 1);
    let cur = basePath;
    for (const part of dirPath.slice(basePath.length + 1).split('/').filter(Boolean)) {
      const parent = getDir(cur);
      parent.subdirs.add(part);
      cur = `${cur}/${part}`;
      getDir(cur);
    }
    getDir(dirPath).files.push(fileName);
  }

  const out = ['% ls-R -- filename database for kpathsea; do not change this line.', ''];
  const emit = (dirPath, relPath) => {
    const entry = dirs.get(dirPath);
    if (!entry) return;
    out.push(`${relPath}:`);
    for (const f of entry.files.sort()) out.push(f);
    const sortedSubs = [...entry.subdirs].sort();
    for (const s of sortedSubs) out.push(s);
    out.push('');
    for (const s of sortedSubs) emit(`${dirPath}/${s}`, `${relPath}/${s}`);
  };
  emit(basePath, '.');
  ensureDir(emFs, basePath);
  emFs.writeFile(`${basePath}/ls-R`, out.join('\n'));
}

async function createEngine(distDir, engine, progname, onLog) {
  const mjsPath = path.resolve(distDir, `${engine}.mjs`);
  const wasmPath = path.resolve(distDir, `${engine}.wasm`);
  const wasmBytes = fs.readFileSync(wasmPath);
  const wasmModule = await WebAssembly.compile(wasmBytes);

  const modNs = await import(pathToFileURL(mjsPath).href);
  const factory = modNs.default;
  if (typeof factory !== 'function') {
    throw new Error(`Expected default async factory export in ${mjsPath}`);
  }

  const texEnv = buildTexEnv();
  const moduleConfig = {
    thisProgram: `/bin/${progname}`,
    noInitialRun: true,
    noExitRuntime: true,
    locateFile: (p) => p,
    instantiateWasm: (imports, successCallback) => {
      WebAssembly.instantiate(wasmModule, imports).then((instance) => successCallback(instance));
      return {};
    },
    print: (line) => onLog(line),
    printErr: (line) => onLog(line),
    preRun: [
      (mod) => {
        if (mod?.ENV) Object.assign(mod.ENV, texEnv);
      },
    ],
  };
  const mod = await factory(moduleConfig);
  // kpathsea's kpse_set_program_name calls lstat(argv[0]) to resolve SELFAUTOLOC.
  ensureDir(mod.FS, '/bin');
  mod.FS.writeFile(`/bin/${progname}`, new Uint8Array());
  return mod;
}

async function dumpFormat({ distDir, engine, progname, iniFile, mountPath, files, outPath, skipSmoke }) {
  const logs = [];
  const mod = await createEngine(distDir, engine, progname, (line) => logs.push(line));
  mountSnapshotFiles(mod.FS, files);
  ensureDir(mod.FS, '/texlive');
  mod.FS.writeFile('/texlive/fonts.conf', FONTS_CONF);
  generateLsR(mod.FS, files);
  ensureDir(mod.FS, '/work');
  mod.FS.chdir('/work');

  const rc = mod.callMain([
    '-ini',
    '-etex',
    '--no-shell-escape',
    '--interaction=nonstopmode',
    '--halt-on-error',
    `-jobname=${progname}`,
    iniFile,
  ]);
  mod._flush_streams();

  const fmtPath = `/work/${progname}.fmt`;
  let fmtBytes;
  try {
    fmtBytes = mod.FS.readFile(fmtPath);
  } catch {
    throw new Error(`Format dump failed for ${progname} (exit ${rc}):\n${logs.slice(-40).join('\n')}`);
  }
  if (rc !== 0 || fmtBytes.byteLength === 0) {
    throw new Error(`Format dump returned exit ${rc} (${fmtBytes.byteLength} bytes):\n${logs.slice(-40).join('\n')}`);
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, fmtBytes);
  console.log(`Dumped ${outPath} (${fmtBytes.byteLength} bytes)`);

  if (!skipSmoke) {
    const smokeLogs = [];
    const smokeMod = await createEngine(distDir, engine, progname, (line) => smokeLogs.push(line));
    mountSnapshotFiles(smokeMod.FS, files);
    ensureDir(smokeMod.FS, '/texlive');
    smokeMod.FS.writeFile('/texlive/fonts.conf', FONTS_CONF);
    ensureDir(smokeMod.FS, path.posix.dirname(mountPath));
    smokeMod.FS.writeFile(mountPath, fmtBytes);
    generateLsR(smokeMod.FS, new Map([...files.entries(), [mountPath, fmtBytes]]));
    ensureDir(smokeMod.FS, '/smoke');
    smokeMod.FS.writeFile('/smoke/hello.tex', '\\documentclass{article}\n\\begin{document}\nHello TeXam.\n\\end{document}\n');
    smokeMod.FS.chdir('/smoke');

    const smokeArgs = ['--no-shell-escape', '--interaction=nonstopmode', '--halt-on-error'];
    if (engine === 'xetex') smokeArgs.push('--no-pdf');
    smokeArgs.push('hello.tex');

    const smokeRc = smokeMod.callMain(smokeArgs);
    smokeMod._flush_streams();
    const expectedExt = engine === 'xetex' ? 'xdv' : 'pdf';
    const outBytes = smokeMod.FS.readFile(`/smoke/hello.${expectedExt}`);
    if (smokeRc !== 0 || outBytes.byteLength === 0) {
      throw new Error(`Smoke compile failed for ${progname} (exit ${smokeRc}):\n${smokeLogs.slice(-40).join('\n')}`);
    }
    console.log(`Smoke-tested ${progname}.fmt -> hello.${expectedExt} (${outBytes.byteLength} bytes)`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const versions = loadVersionsEnv();
  const isCustomSnapshot = args.macroSnapshots.length > 0;
  const inputs = isCustomSnapshot
    ? args.macroSnapshots
    : [`siglum:${versions.MACRO_SNAPSHOT_BASE_URL}#${versions.MACRO_SNAPSHOT_BUNDLES.trim().split(/\s+/).join(',')}`];

  const snapshot = await loadMacroSnapshot(inputs, {
    cacheDir: args.cacheDir,
    texmfCnfPath: args.texmfCnfPath,
    languageDatPath: args.languageDatPath,
    languageDefPath: args.languageDefPath,
    snapshotId: isCustomSnapshot ? undefined : versions.MACRO_SNAPSHOT_ID,
    expectedManifestSha256: isCustomSnapshot ? '' : versions.MACRO_SNAPSHOT_MANIFEST_SHA256,
  });

  // Unless the caller explicitly passed --language-dat, comment out languages whose
  // hyphenation pattern files are not present in the snapshot (e.g., slim Siglum bundles).
  const langDatPath = '/texlive/texmf-dist/tex/generic/config/language.dat';
  if (!args.languageDatPath && snapshot.files.has(langDatPath)) {
    const rawLangDat = new TextDecoder().decode(snapshot.files.get(langDatPath));
    const filtered = filterLanguageDat(rawLangDat, snapshot.files);
    if (filtered.prunedCount > 0) {
      snapshot.files.set(langDatPath, new TextEncoder().encode(filtered.text));
      console.log(
        `Filtered language.dat against snapshot: kept ${filtered.keptCount} languages, pruned ${filtered.prunedCount} missing patterns`,
      );
    }
  }

  const formatsDir = path.join(args.distDir, 'formats');
  await dumpFormat({
    distDir: args.distDir,
    engine: 'pdftex',
    progname: 'pdflatex',
    iniFile: 'pdflatex.ini',
    mountPath: '/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex.fmt',
    files: snapshot.files,
    outPath: path.join(formatsDir, 'pdflatex.fmt'),
    skipSmoke: args.skipSmoke,
  });

  await dumpFormat({
    distDir: args.distDir,
    engine: 'xetex',
    progname: 'xelatex',
    iniFile: 'xelatex.ini',
    mountPath: '/texlive/texmf-dist/texmf-var/web2c/xetex/xelatex.fmt',
    files: snapshot.files,
    outPath: path.join(formatsDir, 'xelatex.fmt'),
    skipSmoke: args.skipSmoke,
  });

  fs.mkdirSync(formatsDir, { recursive: true });
  fs.writeFileSync(
    path.join(formatsDir, 'snapshot-meta.json'),
    `${JSON.stringify(
      {
        macroSnapshotId: snapshot.snapshotId,
        macroSnapshotSha256: snapshot.snapshotSha256,
      },
      null,
      2,
    )}\n`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
