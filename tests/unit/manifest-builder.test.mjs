import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import {
  buildManifest,
  compressBuffer,
  sha256Hex,
} from '../../scripts/lib/manifest-builder.mjs';

function makeFakeDist() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texam-dist-'));
  fs.mkdirSync(path.join(dir, 'formats'), { recursive: true });
  for (const mod of ['pdftex', 'xetex', 'xdvipdfmx', 'bibtex8']) {
    fs.writeFileSync(path.join(dir, `${mod}.wasm`), Buffer.from(`wasm-binary-${mod}-`.repeat(20)));
    fs.writeFileSync(path.join(dir, `${mod}.mjs`), `export default async function create_${mod}() {}`);
  }
  fs.writeFileSync(path.join(dir, 'formats/pdflatex.fmt'), Buffer.from('fmt-pdflatex-'.repeat(20)));
  fs.writeFileSync(path.join(dir, 'formats/xelatex.fmt'), Buffer.from('fmt-xelatex-'.repeat(20)));
  return dir;
}

const SAMPLE_VERSIONS = {
  TEXLIVE_TARBALL_URL: 'https://example.org/texlive-20260301-source.tar.xz',
  TEXLIVE_TARBALL_SHA256: 'a'.repeat(64),
  ZLIB_NG_VERSION: '2.3.3',
  ZLIB_NG_TARBALL_URL: 'https://example.org/zlib-ng-2.3.3.tar.gz',
  ZLIB_NG_TARBALL_SHA256: 'z'.repeat(64),
  FONTCONFIG_VERSION: '2.19.0',
  FONTCONFIG_TARBALL_URL: 'https://example.org/fontconfig-2.19.0.tar.xz',
  FONTCONFIG_TARBALL_SHA256: 'b'.repeat(64),
  EXPAT_VERSION: '2.11.0',
  EXPAT_TARBALL_URL: 'https://example.org/expat-2.11.0.tar.bz2',
  EXPAT_TARBALL_SHA256: 'c'.repeat(64),
  EMSDK_VERSION: '7.0.5',
};

test('builds valid schemaVersion 1 manifest with exact SHA-256 and byte counts', () => {
  const distDir = makeFakeDist();
  try {
    const manifest = buildManifest({
      release: 'v0.1.0-tl2026.20260301',
      generatedAt: '2026-12-30T00:00:00Z',
      distDir,
      versions: SAMPLE_VERSIONS,
      patches: ['0001-kpathsea-emscripten.patch', '0002-web2c-disable-shell-escape.patch'],
      snapshotMeta: {
        macroSnapshotId: 'tl2026-0cc2592f50103429',
        macroSnapshotSha256: 'd'.repeat(64),
      },
      writeCompressed: true,
    });

    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.release, 'v0.1.0-tl2026.20260301');
    assert.equal(manifest.generatedAt, '2026-12-30T00:00:00Z');
    assert.deepEqual(manifest.abi, {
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
    });

    assert.equal(manifest.provenance.texliveSourceUrl, SAMPLE_VERSIONS.TEXLIVE_TARBALL_URL);
    assert.equal(manifest.provenance.texliveSourceSha256, SAMPLE_VERSIONS.TEXLIVE_TARBALL_SHA256);
    assert.equal(manifest.provenance.emsdkVersion, '7.0.5');
    assert.equal(manifest.provenance.macroSnapshotId, 'tl2026-0cc2592f50103429');
    assert.equal(manifest.provenance.macroSnapshotSha256, 'd'.repeat(64));
    assert.deepEqual(manifest.provenance.patches, [
      '0001-kpathsea-emscripten.patch',
      '0002-web2c-disable-shell-escape.patch',
    ]);
    assert.deepEqual(
      manifest.provenance.externalLibraries.map((lib) => lib.name),
      ['zlib-ng', 'fontconfig', 'expat'],
    );

    for (const mod of ['pdftex', 'xetex', 'xdvipdfmx', 'bibtex8']) {
      const wasmBytes = fs.readFileSync(path.join(distDir, `${mod}.wasm`));
      const gzBytes = fs.readFileSync(path.join(distDir, `${mod}.wasm.gz`));
      const brBytes = fs.readFileSync(path.join(distDir, `${mod}.wasm.br`));
      assert.equal(manifest.modules[mod].wasm.path, `${mod}.wasm`);
      assert.equal(manifest.modules[mod].wasm.bytes, wasmBytes.byteLength);
      assert.equal(manifest.modules[mod].wasm.sha256, sha256Hex(wasmBytes));
      assert.equal(manifest.modules[mod].wasm.gzipBytes, gzBytes.byteLength);
      assert.equal(manifest.modules[mod].wasm.brotliBytes, brBytes.byteLength);
      assert.equal(manifest.modules[mod].js.path, `${mod}.mjs`);
    }

    assert.equal(manifest.formats.pdflatex.engine, 'pdftex');
    assert.equal(manifest.formats.pdflatex.mountPath, '/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex.fmt');
    assert.equal(manifest.formats.xelatex.engine, 'xetex');
    assert.equal(manifest.formats.xelatex.mountPath, '/texlive/texmf-dist/texmf-var/web2c/xetex/xelatex.fmt');
  } finally {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
});

test('fails loudly when a required wasm, mjs, or fmt file is missing', () => {
  const distDir = makeFakeDist();
  try {
    fs.unlinkSync(path.join(distDir, 'formats/xelatex.fmt'));
    assert.throws(
      () =>
        buildManifest({
          release: 'v0.1.0',
          generatedAt: '2026-12-30T00:00:00Z',
          distDir,
          versions: SAMPLE_VERSIONS,
          patches: [],
          snapshotMeta: { macroSnapshotId: 'id', macroSnapshotSha256: 'e'.repeat(64) },
        }),
      /xelatex\.fmt/,
    );
  } finally {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
});

test('fails loudly when a required artifact file is zero bytes', () => {
  const distDir = makeFakeDist();
  try {
    fs.writeFileSync(path.join(distDir, 'pdftex.wasm'), Buffer.alloc(0));
    assert.throws(
      () =>
        buildManifest({
          release: 'v0.1.0',
          generatedAt: '2026-12-30T00:00:00Z',
          distDir,
          versions: SAMPLE_VERSIONS,
          patches: [],
          snapshotMeta: { macroSnapshotId: 'id', macroSnapshotSha256: 'e'.repeat(64) },
        }),
      /empty|zero bytes/i,
    );
  } finally {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
});

test('compressBuffer output round-trips cleanly with gunzipSync and brotliDecompressSync', () => {
  const payload = Buffer.from('TeXam WASM compression round-trip check '.repeat(50));
  const { gzip, brotli } = compressBuffer(payload);
  assert.deepEqual(Buffer.from(gunzipSync(gzip)), payload);
  assert.deepEqual(Buffer.from(brotliDecompressSync(brotli)), payload);
});
