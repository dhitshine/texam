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

test('xetex + xdvipdfmx: compiles Unicode/OpenType without /texlive/icu or memory scanning', async () => {
  const bundleSet = await loadPinnedSiglumBundles([
    'core',
    'l3',
    'amsmath',
    'fonts-lm-otf',
    'fonts-lm-tfm',
    'fonts-cm',
    'fonts-misc',
    'dvips',
    'extra-maps',
    'extra-xetex-lang',
    'tex-xelatex',
    'tex-xetex',
  ]);
  const fmtBytes = new Uint8Array(
    fs.readFileSync(path.join(DEFAULT_DIST_DIR, 'formats/xelatex.fmt')),
  );

  // NOTE: Siglum tl2026-0cc2592f50103429 omits fontspec.sty; test Fontconfig family-name lookup
  // directly via XeTeX primitive \font syntax alongside Latin accents, math, and UAX #14 wrapping.
  const tex = `\\documentclass{article}
\\usepackage{amsmath}
\\font\\fcfont="Latin Modern Roman" at 10pt
\\begin{document}
{\\fcfont Fontconfig lookup OK.}
Unicode accents: café, naïve, über.
Line-break check: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
\\begin{equation}
  e^{i\\pi} + 1 = 0
\\end{equation}
\\end{document}
`;

  const hashes = [];
  for (let run = 0; run < 2; run += 1) {
    const xeLogs = [];
    const xeMod = await loadEngineViaDataUrl(DEFAULT_DIST_DIR, 'xetex', {
      thisProgram: '/bin/xelatex',
      onStdout: (line) => xeLogs.push(line),
      onStderr: (line) => xeLogs.push(line),
    });

    assert.equal(xeMod.ENV.ICU_DATA, undefined, 'xetex must not require ICU_DATA env var');
    mountBundleFiles(
      xeMod.FS,
      bundleSet,
      new Map([['/texlive/texmf-dist/texmf-var/web2c/xetex/xelatex.fmt', fmtBytes]]),
    );
    assert.equal(xeMod.FS.analyzePath('/texlive/icu').exists, false, 'must not mount /texlive/icu');

    ensureDir(xeMod.FS, '/work');
    xeMod.FS.writeFile('/work/uni.tex', tex);
    xeMod.FS.chdir('/work');

    const xeRc = xeMod.callMain([
      '--no-shell-escape',
      '--interaction=nonstopmode',
      '--halt-on-error',
      '--no-pdf',
      '--synctex=-1',
      'uni.tex',
    ]);
    xeMod._flush_streams();
    assert.equal(xeRc, 0, `xetex run ${run} failed:\n${xeLogs.slice(-40).join('\n')}`);
    assert.equal(/cnvalias/i.test(xeLogs.join('\n')), false, 'must not emit cnvalias errors');

    const xdv = xeMod.FS.readFile('/work/uni.xdv');
    assert.ok(xdv.byteLength > 0);

    const dpxLogs = [];
    const dpxMod = await loadEngineViaDataUrl(DEFAULT_DIST_DIR, 'xdvipdfmx', {
      thisProgram: '/bin/xdvipdfmx',
      onStdout: (line) => dpxLogs.push(line),
      onStderr: (line) => dpxLogs.push(line),
    });
    mountBundleFiles(dpxMod.FS, bundleSet);
    ensureDir(dpxMod.FS, '/work');
    dpxMod.FS.writeFile('/work/uni.xdv', xdv);
    dpxMod.FS.chdir('/work');

    const dpxRc = dpxMod.callMain(['-o', '/work/uni.pdf', '/work/uni.xdv']);
    dpxMod._flush_streams();
    assert.equal(dpxRc, 0, `xdvipdfmx run ${run} failed:\n${dpxLogs.join('\n')}`);

    const pdf = dpxMod.FS.readFile('/work/uni.pdf');
    assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), '%PDF-');
    hashes.push(sha256Hex(pdf));
  }

  assert.equal(hashes[0], hashes[1], 'xetex + xdvipdfmx must produce deterministic PDFs');
});
