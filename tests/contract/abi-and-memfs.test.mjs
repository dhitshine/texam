import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_DIST_DIR,
  FONTS_CONF,
  ensureDir,
  loadEngineViaDataUrl,
  loadPinnedSiglumBundles,
  writeLsR,
} from '../helpers/engine-loader.mjs';
import { mountLazyFile, patchMemfsForLazyLoading } from '../helpers/lazy-memfs-vfs.mjs';

const ENGINES = [
  { name: 'pdftex', prog: '/bin/pdflatex' },
  { name: 'xetex', prog: '/bin/xelatex' },
  { name: 'xdvipdfmx', prog: '/bin/xdvipdfmx' },
  { name: 'bibtex8', prog: '/bin/bibtex8' },
];

for (const { name, prog } of ENGINES) {
  test(`${name}: loads ES6 module, guards worker Blob URL scriptDirectory, exposes classic MEMFS ABI, and flushes --version output`, async () => {
    const mjsSource = fs.readFileSync(path.join(DEFAULT_DIST_DIR, `${name}.mjs`), 'utf8');
    assert.ok(
      mjsSource.includes('locateFile') && !mjsSource.includes('WasmFS'),
      `${name}.mjs must support locateFile for worker Blob URLs and use classic MEMFS`,
    );

    const stdout = [];
    const stderr = [];
    const mod = await loadEngineViaDataUrl(DEFAULT_DIST_DIR, name, {
      thisProgram: prog,
      onStdout: (line) => stdout.push(line),
      onStderr: (line) => stderr.push(line),
    });

    assert.equal(typeof mod.callMain, 'function');
    assert.equal(typeof mod._flush_streams, 'function');
    assert.ok(mod.ENV && typeof mod.ENV === 'object');
    assert.equal(mod.ENV.TEXMFCNF, '/texlive/texmf-dist/web2c');
    assert.equal(mod.ENV.SOURCE_DATE_EPOCH, '1577836800');
    assert.ok(mod.FS && typeof mod.FS === 'object');

    for (const fn of [
      'lookupPath',
      'analyzePath',
      'stat',
      'isDir',
      'mkdir',
      'rmdir',
      'readdir',
      'unlink',
      'readFile',
      'writeFile',
      'chdir',
      'unmount',
    ]) {
      assert.equal(typeof mod.FS[fn], 'function', `${name} missing FS.${fn}`);
    }
    assert.ok(Array.isArray(mod.FS.root?.mount?.mounts), `${name} missing FS.root.mount.mounts`);

    const memfs = mod.FS.filesystems?.MEMFS;
    assert.ok(memfs, `${name} missing FS.filesystems.MEMFS (is WASMFS enabled?)`);
    assert.equal(typeof memfs.createNode, 'function');
    assert.equal(typeof memfs.stream_ops?.read, 'function');
    assert.equal(typeof memfs.ops_table?.file?.stream?.read, 'function');
    if (memfs.stream_ops?.mmap !== undefined) {
      assert.equal(typeof memfs.ops_table?.file?.stream?.mmap, 'function');
    }

    const rc = mod.callMain(['--version']);
    mod._flush_streams();
    assert.equal(rc, 0, `${name} --version failed: ${stderr.join('\n')}`);
    assert.ok(stdout.join('\n').length > 0, `${name} --version emitted empty stdout after _flush_streams()`);
  });
}

test('pdftex: honors thisProgram passed to factory and supports post-init MEMFS lazy reads', async () => {
  const bundleSet = await loadPinnedSiglumBundles([
    'core',
    'l3',
    'fonts-cm',
    'fonts-misc',
    'fonts-lm-tfm',
    'fonts-lm-type1',
    'dvips',
    'extra-maps',
  ]);
  const fmtBytes = new Uint8Array(
    fs.readFileSync(path.join(DEFAULT_DIST_DIR, 'formats/pdflatex.fmt')),
  );
  const logs = [];
  const mod = await loadEngineViaDataUrl(DEFAULT_DIST_DIR, 'pdftex', {
    thisProgram: '/bin/pdflatex',
    onStdout: (line) => logs.push(line),
    onStderr: (line) => logs.push(line),
  });

  const stats = patchMemfsForLazyLoading(mod.FS, (marker) =>
    bundleSet.bundles.get(marker.bundleName).slice(marker.start, marker.end),
  );

  // Mount core format + config eagerly, lazily mount .sty/.tex/.tfm files, THEN write ls-R.
  const allPaths = new Set();
  const fmtDest = '/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex.fmt';
  ensureDir(mod.FS, path.posix.dirname(fmtDest));
  mod.FS.writeFile(fmtDest, fmtBytes);
  allPaths.add(fmtDest);

  for (const [filePath, entry] of Object.entries(bundleSet.manifest)) {
    if (!entry?.bundle || !bundleSet.bundles.has(entry.bundle)) continue;
    if (filePath.endsWith('/ls-R')) continue;
    if (filePath.endsWith('texmf.cnf') || filePath.endsWith('.map') || filePath.endsWith('.pfb') || filePath.endsWith('.enc')) {
      const slash = filePath.lastIndexOf('/');
      ensureDir(mod.FS, slash > 0 ? filePath.slice(0, slash) : '/');
      mod.FS.writeFile(
        filePath,
        bundleSet.bundles.get(entry.bundle).slice(entry.start, entry.end),
      );
    } else {
      mountLazyFile(mod.FS, filePath, entry.bundle, entry.start, entry.end);
    }
    allPaths.add(filePath);
  }
  ensureDir(mod.FS, '/texlive');
  mod.FS.writeFile('/texlive/fonts.conf', FONTS_CONF);
  writeLsR(mod.FS, allPaths);

  ensureDir(mod.FS, '/work');
  mod.FS.writeFile(
    '/work/lazy.tex',
    '\\documentclass{article}\n\\begin{document}\nLazy MEMFS test.\n\\end{document}\n',
  );
  mod.FS.chdir('/work');

  const rc = mod.callMain(['--no-shell-escape', '--interaction=nonstopmode', '--halt-on-error', 'lazy.tex']);
  mod._flush_streams();
  assert.equal(rc, 0, `pdftex lazy compile failed:\n${logs.slice(-40).join('\n')}`);
  assert.ok(stats.lazyReadCount > 0, 'expected at least one lazy MEMFS byte-range read');
  const pdf = mod.FS.readFile('/work/lazy.pdf');
  assert.ok(pdf.byteLength > 0);
});
