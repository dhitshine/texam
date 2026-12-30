import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { sha256Hex } from '../../scripts/lib/siglum-cache.mjs';
import {
  DEFAULT_DIST_DIR,
  ensureDir,
  loadEngineViaDataUrl,
  loadPinnedSiglumBundles,
  mountBundleFiles,
} from '../helpers/engine-loader.mjs';

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../fixtures');
const PDF_BUNDLES = [
  'core',
  'l3',
  'graphics',
  'hyperref',
  'tex-latex-misc',
  'fonts-cm',
  'fonts-misc',
  'fonts-lm-tfm',
  'fonts-lm-type1',
  'dvips',
  'extra-maps',
];

async function setupPdftex() {
  const bundleSet = await loadPinnedSiglumBundles(PDF_BUNDLES);
  const fmtBytes = new Uint8Array(
    fs.readFileSync(path.join(DEFAULT_DIST_DIR, 'formats/pdflatex.fmt')),
  );
  const logs = [];
  const mod = await loadEngineViaDataUrl(DEFAULT_DIST_DIR, 'pdftex', {
    thisProgram: '/bin/pdflatex',
    onStdout: (line) => logs.push(line),
    onStderr: (line) => logs.push(line),
  });
  mountBundleFiles(
    mod.FS,
    bundleSet,
    new Map([['/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex.fmt', fmtBytes]]),
  );
  ensureDir(mod.FS, '/work');
  mod.FS.chdir('/work');
  return { mod, logs, bundleSet, fmtBytes };
}

test('pdftex: supports SyncTeX, PNG/PDF embedding, and deterministic SOURCE_DATE_EPOCH output', async () => {
  const samplePng = new Uint8Array(fs.readFileSync(path.join(FIXTURES_DIR, 'sample.png')));
  const samplePdf = new Uint8Array(fs.readFileSync(path.join(FIXTURES_DIR, 'sample.pdf')));
  const texSource = `\\documentclass{article}
\\usepackage{graphicx}
\\begin{document}
\\section{TeXam}
Hello deterministic PDF.
\\includegraphics[width=1cm]{sample.png}
\\includegraphics[width=1cm]{sample.pdf}
\\end{document}
`;

  const hashes = [];
  for (let run = 0; run < 2; run += 1) {
    const { mod, logs } = await setupPdftex();
    mod.FS.writeFile('/work/sample.png', samplePng);
    mod.FS.writeFile('/work/sample.pdf', samplePdf);
    mod.FS.writeFile('/work/doc.tex', texSource);

    const rc = mod.callMain([
      '--no-shell-escape',
      '--interaction=nonstopmode',
      '--file-line-error',
      '--halt-on-error',
      '--synctex=-1',
      'doc.tex',
    ]);
    mod._flush_streams();
    assert.equal(rc, 0, `pdftex run ${run} failed:\n${logs.slice(-40).join('\n')}`);

    const pdf = mod.FS.readFile('/work/doc.pdf');
    assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), '%PDF-');
    const synctex = mod.FS.readFile('/work/doc.synctex');
    assert.ok(synctex.byteLength > 0, 'expected non-empty .synctex output');
    hashes.push(sha256Hex(pdf));
  }

  assert.equal(hashes[0], hashes[1], 'two runs with identical SOURCE_DATE_EPOCH must be byte-identical');
});

test('pdftex: supports custom preamble .fmt dumping (-ini) and reuse', async () => {
  const { mod: iniMod, logs: iniLogs, bundleSet, fmtBytes } = await setupPdftex();
  iniMod.FS.writeFile('/myformat.ini', '\\documentclass{article}\n\\newcommand{\\texamGreeting}{Hi}\n\\dump\n');

  const iniRc = iniMod.callMain([
    '-ini',
    '--no-shell-escape',
    '--interaction=nonstopmode',
    '--halt-on-error',
    '-jobname=myformat',
    '&/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex',
    '/myformat.ini',
  ]);
  iniMod._flush_streams();
  assert.equal(iniRc, 0, `custom -ini failed:\n${iniLogs.slice(-40).join('\n')}`);
  const customFmt = iniMod.FS.readFile('/work/myformat.fmt');
  assert.ok(customFmt.byteLength > 0);

  const runLogs = [];
  const runMod = await loadEngineViaDataUrl(DEFAULT_DIST_DIR, 'pdftex', {
    thisProgram: '/bin/pdflatex',
    onStdout: (line) => runLogs.push(line),
    onStderr: (line) => runLogs.push(line),
  });
  mountBundleFiles(
    runMod.FS,
    bundleSet,
    new Map([
      ['/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex.fmt', fmtBytes],
      ['/custom.fmt', customFmt],
    ]),
  );
  ensureDir(runMod.FS, '/work');
  runMod.FS.writeFile('/work/body.tex', '\\begin{document}\n\\texamGreeting\n\\end{document}\n');
  runMod.FS.chdir('/work');

  const runRc = runMod.callMain([
    '--no-shell-escape',
    '--interaction=nonstopmode',
    '--halt-on-error',
    '-fmt=/custom',
    'body.tex',
  ]);
  runMod._flush_streams();
  assert.equal(runRc, 0, `custom .fmt compile failed:\n${runLogs.slice(-40).join('\n')}`);
  assert.ok(runMod.FS.readFile('/work/body.pdf').byteLength > 0);
});

test('pdftex: blocks \\write18 even if caller omits --no-shell-escape', async () => {
  const { mod, logs } = await setupPdftex();
  mod.FS.writeFile(
    '/work/sec.tex',
    '\\documentclass{article}\n\\begin{document}\n\\immediate\\write18{echo pwned > /pwned.txt}\nSafe.\n\\end{document}\n',
  );

  const rc = mod.callMain(['--interaction=nonstopmode', 'sec.tex']);
  mod._flush_streams();
  assert.equal(rc, 0, `unexpected failure:\n${logs.slice(-40).join('\n')}`);
  assert.equal(mod.FS.analyzePath('/pwned.txt').exists, false, '\\write18 must not create /pwned.txt');
});
