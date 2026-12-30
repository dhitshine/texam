import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

import { sha256Hex } from './siglum-cache.mjs';

export { sha256Hex };

const ENGINE_MODULES = ['pdftex', 'xetex', 'xdvipdfmx', 'bibtex8'];
const FORMAT_SPECS = [
  {
    name: 'pdflatex',
    engine: 'pdftex',
    relPath: 'formats/pdflatex.fmt',
    mountPath: '/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex.fmt',
  },
  {
    name: 'xelatex',
    engine: 'xetex',
    relPath: 'formats/xelatex.fmt',
    mountPath: '/texlive/texmf-dist/texmf-var/web2c/xetex/xelatex.fmt',
  },
];

export function compressBuffer(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const gzip = new Uint8Array(gzipSync(input, { level: 9 }));
  const brotli = new Uint8Array(
    brotliCompressSync(input, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }),
  );
  return { gzip, brotli };
}

function readRequiredNonEmpty(distDir, relPath) {
  const fullPath = path.join(distDir, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing required artifact: ${relPath} (${fullPath})`);
  }
  const bytes = new Uint8Array(fs.readFileSync(fullPath));
  if (bytes.byteLength === 0) {
    throw new Error(`Required artifact is empty (zero bytes): ${relPath}`);
  }
  return { fullPath, bytes };
}

function describeCompressible(distDir, relPath, writeCompressed) {
  const { fullPath, bytes } = readRequiredNonEmpty(distDir, relPath);
  const { gzip, brotli } = compressBuffer(bytes);
  if (writeCompressed) {
    fs.writeFileSync(`${fullPath}.gz`, gzip);
    fs.writeFileSync(`${fullPath}.br`, brotli);
  }
  return {
    path: relPath,
    bytes: bytes.byteLength,
    sha256: sha256Hex(bytes),
    gzipBytes: gzip.byteLength,
    brotliBytes: brotli.byteLength,
  };
}

export function buildManifest({
  release,
  generatedAt,
  distDir,
  versions,
  patches,
  snapshotMeta,
  writeCompressed = false,
}) {
  if (!release || typeof release !== 'string') {
    throw new Error('Manifest release tag is required');
  }
  if (!snapshotMeta?.macroSnapshotId || !snapshotMeta?.macroSnapshotSha256) {
    throw new Error('snapshotMeta must include macroSnapshotId and macroSnapshotSha256');
  }

  const modules = {};
  for (const modName of ENGINE_MODULES) {
    const wasm = describeCompressible(distDir, `${modName}.wasm`, writeCompressed);
    const jsFile = readRequiredNonEmpty(distDir, `${modName}.mjs`);
    modules[modName] = {
      wasm,
      js: {
        path: `${modName}.mjs`,
        bytes: jsFile.bytes.byteLength,
        sha256: sha256Hex(jsFile.bytes),
      },
    };
  }

  const formats = {};
  for (const spec of FORMAT_SPECS) {
    const info = describeCompressible(distDir, spec.relPath, writeCompressed);
    formats[spec.name] = {
      engine: spec.engine,
      mountPath: spec.mountPath,
      ...info,
    };
  }

  return {
    schemaVersion: 1,
    release,
    generatedAt,
    abi: {
      filesystem: 'emscripten-classic-memfs',
      argvConvention: 'posix-thisProgram',
      wasmFeatures: [
        'simd128',
        'bulk-memory',
        'nontrapping-fptoint',
        'sign-ext',
        'tail-call',
        'extended-const',
      ],
      singleThreaded: true,
    },
    provenance: {
      texliveSourceUrl: versions.TEXLIVE_TARBALL_URL,
      texliveSourceSha256: versions.TEXLIVE_TARBALL_SHA256,
      externalLibraries: [
        {
          name: 'zlib-ng',
          version: versions.ZLIB_NG_VERSION,
          url: versions.ZLIB_NG_TARBALL_URL,
          sha256: versions.ZLIB_NG_TARBALL_SHA256,
          license: 'Zlib',
        },
        {
          name: 'fontconfig',
          version: versions.FONTCONFIG_VERSION,
          url: versions.FONTCONFIG_TARBALL_URL,
          sha256: versions.FONTCONFIG_TARBALL_SHA256,
          license: 'MIT',
        },
        {
          name: 'expat',
          version: versions.EXPAT_VERSION,
          url: versions.EXPAT_TARBALL_URL,
          sha256: versions.EXPAT_TARBALL_SHA256,
          license: 'MIT',
        },
      ],
      emsdkVersion: versions.EMSDK_VERSION,
      macroSnapshotId: snapshotMeta.macroSnapshotId,
      macroSnapshotSha256: snapshotMeta.macroSnapshotSha256,
      patches: [...patches].sort(),
    },
    modules,
    formats,
  };
}
