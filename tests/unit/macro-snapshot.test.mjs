import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  filterLanguageDat,
  loadMacroSnapshot,
  normalizeSnapshotPath,
} from '../../scripts/lib/macro-snapshot.mjs';

function makeTempDir(prefix = 'texam-snap-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFileTree(root, entries) {
  for (const [rel, content] of Object.entries(entries)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

test('layers multiple directories with later layer overriding earlier files', async () => {
  const dirA = makeTempDir('texam-snap-a-');
  const dirB = makeTempDir('texam-snap-b-');
  try {
    writeFileTree(dirA, {
      'texlive/texmf-dist/web2c/texmf.cnf': 'main_memory = 5000000\n',
      'texlive/texmf-dist/tex/latex/base/latex.ltx': 'v1',
      'texlive/texmf-dist/tex/generic/config/language.dat': 'english hyphen.tex\n',
    });
    writeFileTree(dirB, {
      'texlive/texmf-dist/tex/latex/base/latex.ltx': 'v2',
    });

    const snap = await loadMacroSnapshot([dirA, dirB]);
    assert.equal(
      new TextDecoder().decode(snap.files.get('/texlive/texmf-dist/tex/latex/base/latex.ltx')),
      'v2',
    );
    assert.equal(
      new TextDecoder().decode(snap.files.get('/texlive/texmf-dist/web2c/texmf.cnf')),
      'main_memory = 5000000\n',
    );
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('rejects path traversal entries containing ..', async () => {
  assert.throws(() => normalizeSnapshotPath('../etc/passwd'), /escapes root|invalid/i);
  assert.throws(() => normalizeSnapshotPath('/texlive/../../etc/passwd'), /escapes root|invalid/i);
  assert.throws(() => normalizeSnapshotPath('a\0b'), /invalid|nul/i);
  assert.equal(normalizeSnapshotPath('texlive/texmf-dist/web2c/texmf.cnf'), '/texlive/texmf-dist/web2c/texmf.cnf');

  const dir = makeTempDir('texam-snap-trav-');
  try {
    const bundleBytes = gzipSync(Buffer.from('evil'));
    writeFileTree(dir, {
      'file-manifest.json': JSON.stringify({
        '/texlive/../../etc/passwd': { bundle: 'bad', start: 0, end: 4 },
      }),
      'bad.data.gz': bundleBytes,
    });

    await assert.rejects(() => loadMacroSnapshot([dir]), /escapes root|invalid/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('decodes Siglum bundle format with gzipped .data.gz and slices byte ranges accurately', async () => {
  const dir = makeTempDir('texam-snap-siglum-');
  try {
    const cnf = 'main_memory = 6000000\n';
    const ini = '\\input latex.ltx\n';
    const lang = 'english hyphen.tex\n';
    const raw = Buffer.concat([Buffer.from(cnf), Buffer.from(ini), Buffer.from(lang)]);
    const gz = gzipSync(raw);

    writeFileTree(dir, {
      'file-manifest.json': JSON.stringify({
        '/texlive/texmf-dist/web2c/texmf.cnf': { bundle: 'core', start: 0, end: cnf.length },
        '/texlive/texmf-dist/tex/latex/tex-ini-files/pdflatex.ini': {
          bundle: 'core',
          start: cnf.length,
          end: cnf.length + ini.length,
        },
        '/texlive/texmf-dist/tex/generic/config/language.dat': {
          bundle: 'core',
          start: cnf.length + ini.length,
          end: raw.length,
        },
      }),
      'core.data.gz': gz,
    });

    const snap = await loadMacroSnapshot([dir]);
    assert.equal(
      new TextDecoder().decode(snap.files.get('/texlive/texmf-dist/web2c/texmf.cnf')),
      cnf,
    );
    assert.equal(
      new TextDecoder().decode(
        snap.files.get('/texlive/texmf-dist/tex/latex/tex-ini-files/pdflatex.ini'),
      ),
      ini,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects corrupted Siglum bundle entry where end < start or end exceeds bundle length', async () => {
  const dir1 = makeTempDir('texam-snap-bad-range1-');
  const dir2 = makeTempDir('texam-snap-bad-range2-');
  try {
    writeFileTree(dir1, {
      'file-manifest.json': JSON.stringify({
        '/texlive/texmf-dist/web2c/texmf.cnf': { bundle: 'core', start: 10, end: 5 },
      }),
      'core.data.gz': gzipSync(Buffer.from('0123456789abcdef')),
    });
    await assert.rejects(() => loadMacroSnapshot([dir1]), /range/i);

    writeFileTree(dir2, {
      'file-manifest.json': JSON.stringify({
        '/texlive/texmf-dist/web2c/texmf.cnf': { bundle: 'core', start: 0, end: 999 },
      }),
      'core.data.gz': gzipSync(Buffer.from('short')),
    });
    await assert.rejects(() => loadMacroSnapshot([dir2]), /range|exceeds/i);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('errors clearly when texmf.cnf is missing from snapshot and no override is supplied', async () => {
  const dir = makeTempDir('texam-snap-nocnf-');
  try {
    writeFileTree(dir, {
      'texlive/texmf-dist/tex/latex/base/latex.ltx': 'hello',
    });
    await assert.rejects(() => loadMacroSnapshot([dir]), /texmf\.cnf/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('applies --texmf-cnf and --language-dat overrides when provided', async () => {
  const dir = makeTempDir('texam-snap-ovr-');
  const ovrDir = makeTempDir('texam-snap-ovr-files-');
  try {
    writeFileTree(dir, {
      'texlive/texmf-dist/tex/latex/base/latex.ltx': 'hello',
    });
    writeFileTree(ovrDir, {
      'texmf.cnf': 'main_memory = 7000000\n',
      'language.dat': 'english hyphen.tex\n',
      'language.def': '\\addlanguage{english}{hyphen}{}{2}{2}\n',
    });

    const snap = await loadMacroSnapshot([dir], {
      texmfCnfPath: path.join(ovrDir, 'texmf.cnf'),
      languageDatPath: path.join(ovrDir, 'language.dat'),
      languageDefPath: path.join(ovrDir, 'language.def'),
    });

    assert.equal(
      new TextDecoder().decode(snap.files.get('/texlive/texmf-dist/web2c/texmf.cnf')),
      'main_memory = 7000000\n',
    );
    assert.equal(
      new TextDecoder().decode(snap.files.get('/texlive/texmf-dist/tex/generic/config/language.dat')),
      'english hyphen.tex\n',
    );
    assert.equal(
      new TextDecoder().decode(snap.files.get('/texlive/texmf-dist/tex/generic/config/language.def')),
      '\\addlanguage{english}{hyphen}{}{2}{2}\n',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(ovrDir, { recursive: true, force: true });
  }
});

test('computes deterministic snapshotSha256 across repeated calls with identical content', async () => {
  const dir1 = makeTempDir('texam-snap-det1-');
  const dir2 = makeTempDir('texam-snap-det2-');
  try {
    const tree = {
      'texlive/texmf-dist/web2c/texmf.cnf': 'main_memory = 5000000\n',
      'texlive/texmf-dist/tex/generic/config/language.dat': 'english hyphen.tex\n',
      'texlive/texmf-dist/a.tex': 'alpha',
      'texlive/texmf-dist/b.tex': 'beta',
    };
    writeFileTree(dir1, tree);
    writeFileTree(dir2, tree);

    const s1 = await loadMacroSnapshot([dir1]);
    const s2 = await loadMacroSnapshot([dir2]);
    assert.match(s1.snapshotSha256, /^[a-f0-9]{64}$/);
    assert.equal(s1.snapshotSha256, s2.snapshotSha256);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('loads a .tar.gz archive snapshot cleanly', async () => {
  const srcDir = makeTempDir('texam-snap-tar-src-');
  const tarDir = makeTempDir('texam-snap-tar-out-');
  try {
    writeFileTree(srcDir, {
      'texlive/texmf-dist/web2c/texmf.cnf': 'main_memory = 5000000\n',
      'texlive/texmf-dist/tex/generic/config/language.dat': 'english hyphen.tex\n',
      'texlive/texmf-dist/tex/latex/base/latex.ltx': 'from-tar',
    });
    const archivePath = path.join(tarDir, 'snapshot.tar.gz');
    execFileSync('tar', ['-czf', archivePath, '-C', srcDir, 'texlive']);

    const snap = await loadMacroSnapshot([archivePath]);
    assert.equal(
      new TextDecoder().decode(snap.files.get('/texlive/texmf-dist/tex/latex/base/latex.ltx')),
      'from-tar',
    );
  } finally {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(tarDir, { recursive: true, force: true });
  }
});

test('rejects path traversal via entry.bundle in Siglum manifest', async () => {
  const dir = makeTempDir('texam-snap-bad-bundle-');
  try {
    writeFileTree(dir, {
      'file-manifest.json': JSON.stringify({
        '/texlive/texmf-dist/web2c/texmf.cnf': { bundle: '../../secret', start: 0, end: 4 },
      }),
    });
    await assert.rejects(() => loadMacroSnapshot([dir]), /invalid bundle name/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('errors clearly when language.dat is missing from snapshot and no override is supplied', async () => {
  const dir = makeTempDir('texam-snap-nolang-');
  try {
    writeFileTree(dir, {
      'texlive/texmf-dist/web2c/texmf.cnf': 'main_memory = 5000000\n',
    });
    await assert.rejects(() => loadMacroSnapshot([dir]), /language\.dat/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects truncated or non-gzip .data.gz bundle files instead of passing through', async () => {
  const dir = makeTempDir('texam-snap-trunc-gz-');
  try {
    writeFileTree(dir, {
      'file-manifest.json': JSON.stringify({
        '/texlive/texmf-dist/web2c/texmf.cnf': { bundle: 'core', start: 0, end: 1 },
      }),
      'core.data.gz': Buffer.from([0x1f]),
    });
    await assert.rejects(() => loadMacroSnapshot([dir]), /gzip|unexpected end|corrupt/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('filterLanguageDat keeps available patterns with synonyms and comments out missing ones', () => {
  const files = new Map([
    ['/texlive/texmf-dist/tex/generic/hyphen/hyphen.tex', new Uint8Array()],
    ['/texlive/texmf-dist/tex/generic/hyph-utf8/loadhyph/loadhyph-en-gb.tex', new Uint8Array()],
  ]);
  const raw = [
    '% comment',
    'english hyphen.tex % default',
    '=usenglish',
    'german-x-2024-02-28 dehypht-x-2024-02-28.tex',
    '=german-x-latest',
    'ukenglish loadhyph-en-gb.tex',
    '=british',
    '',
  ].join('\n');

  const res = filterLanguageDat(raw, files);
  assert.equal(res.keptCount, 2);
  assert.equal(res.prunedCount, 1);
  assert.match(res.text, /^english hyphen\.tex/m);
  assert.match(res.text, /^=usenglish$/m);
  assert.match(res.text, /^%! pruned .*german-x-2024-02-28/m);
  assert.match(res.text, /^%! pruned .*=german-x-latest$/m);
  assert.match(res.text, /^ukenglish loadhyph-en-gb\.tex$/m);
  assert.match(res.text, /^=british$/m);
});
