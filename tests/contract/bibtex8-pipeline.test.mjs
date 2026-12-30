import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_DIST_DIR,
  ensureDir,
  loadEngineViaDataUrl,
  loadPinnedSiglumBundles,
  mountBundleFiles,
} from '../helpers/engine-loader.mjs';

test('bibtex8: completes pdftex -> bibtex8 --8bit -> pdftex -> pdftex citation pipeline', async () => {
  const bundleSet = await loadPinnedSiglumBundles([
    'core',
    'l3',
    'bibtex',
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

  const tex = `\\documentclass{article}
\\begin{document}
Citation test \\cite{knuth1984}.
\\bibliographystyle{plain}
\\bibliography{refs}
\\end{document}
`;
  const bib = `@book{knuth1984,
  author = {Donald E. Knuth},
  title = {The TeXbook},
  year = {1984},
  publisher = {Addison-Wesley}
}
`;

  let auxFiles = new Map();

  async function runPdftexPass() {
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
    mod.FS.writeFile('/work/paper.tex', tex);
    mod.FS.writeFile('/work/refs.bib', bib);
    for (const [name, data] of auxFiles) mod.FS.writeFile(`/work/${name}`, data);
    mod.FS.chdir('/work');

    const rc = mod.callMain(['--no-shell-escape', '--interaction=nonstopmode', '--halt-on-error', 'paper.tex']);
    mod._flush_streams();
    assert.equal(rc, 0, `pdftex pass failed:\n${logs.slice(-40).join('\n')}`);
    for (const ext of ['.aux', '.bbl', '.blg']) {
      if (mod.FS.analyzePath(`/work/paper${ext}`).exists) {
        auxFiles.set(`paper${ext}`, mod.FS.readFile(`/work/paper${ext}`));
      }
    }
    return {
      pdf: mod.FS.readFile('/work/paper.pdf'),
      log: mod.FS.readFile('/work/paper.log', { encoding: 'utf8' }),
    };
  }

  await runPdftexPass();

  const bibLogs = [];
  const bibMod = await loadEngineViaDataUrl(DEFAULT_DIST_DIR, 'bibtex8', {
    thisProgram: '/bin/bibtex8',
    onStdout: (line) => bibLogs.push(line),
    onStderr: (line) => bibLogs.push(line),
  });
  mountBundleFiles(bibMod.FS, bundleSet);
  ensureDir(bibMod.FS, '/work');
  bibMod.FS.writeFile('/work/refs.bib', bib);
  for (const [name, data] of auxFiles) bibMod.FS.writeFile(`/work/${name}`, data);
  bibMod.FS.chdir('/work');

  const bibRc = bibMod.callMain(['--8bit', 'paper']);
  bibMod._flush_streams();
  assert.equal(bibRc, 0, `bibtex8 failed:\n${bibLogs.join('\n')}`);
  const bbl = bibMod.FS.readFile('/work/paper.bbl');
  assert.ok(bbl.byteLength > 0, 'expected non-empty .bbl output');
  auxFiles.set('paper.bbl', bbl);

  await runPdftexPass();
  const finalPass = await runPdftexPass();
  assert.ok(finalPass.pdf.byteLength > 0);
  assert.equal(/Citation `knuth1984' .* undefined/i.test(finalPass.log), false);
});
