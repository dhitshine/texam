import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  maybeGunzip,
  resolveSiglumBundleSet,
  sha256Hex,
  validateBundleName,
} from './siglum-cache.mjs';

const TEXMF_CNF_DEST = '/texlive/texmf-dist/web2c/texmf.cnf';
const LANGUAGE_DAT_DEST = '/texlive/texmf-dist/tex/generic/config/language.dat';
const LANGUAGE_DEF_DEST = '/texlive/texmf-dist/tex/generic/config/language.def';

export function filterLanguageDat(rawText, filesMap) {
  const availableBasenames = new Set();
  for (const filePath of filesMap.keys()) {
    availableBasenames.add(path.posix.basename(filePath));
  }

  const outLines = [];
  let keptCount = 0;
  let prunedCount = 0;
  let lastLangKept = true;

  for (const line of rawText.split(/\r?\n/)) {
    const uncommented = line.split('%')[0].trim();
    if (!uncommented) {
      outLines.push(line);
      continue;
    }

    if (uncommented.startsWith('=')) {
      if (lastLangKept) {
        outLines.push(line);
      } else {
        outLines.push(`%! pruned (missing parent pattern): ${line}`);
      }
      continue;
    }

    const parts = uncommented.split(/\s+/);
    const patternFile = parts[1];
    const exceptionFile = parts[2];
    const hasPattern = Boolean(patternFile && availableBasenames.has(patternFile));
    const hasException = !exceptionFile || availableBasenames.has(exceptionFile);

    if (hasPattern && hasException) {
      lastLangKept = true;
      keptCount += 1;
      outLines.push(line);
    } else {
      lastLangKept = false;
      prunedCount += 1;
      outLines.push(`%! pruned (missing ${patternFile ?? 'pattern'}): ${line}`);
    }
  }

  return {
    text: outLines.join('\n'),
    keptCount,
    prunedCount,
  };
}

export function normalizeSnapshotPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.includes('\0')) {
    throw new Error(`Invalid snapshot path: ${JSON.stringify(rawPath)}`);
  }

  const slashes = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = slashes.split('/');
  const resolved = [];

  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      throw new Error(`Snapshot path escapes root: ${rawPath}`);
    }
    resolved.push(part);
  }

  if (resolved.length === 0) {
    throw new Error(`Invalid empty snapshot path: ${JSON.stringify(rawPath)}`);
  }
  return `/${resolved.join('/')}`;
}

function readDirectoryTree(dirPath, files) {
  const walk = (absDir, relPrefix) => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const full = path.join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        const dest = normalizeSnapshotPath(rel);
        files.set(dest, new Uint8Array(fs.readFileSync(full)));
      }
    }
  };
  walk(dirPath, '');
}

function extractArchiveToMap(archivePath, files) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'texam-snap-extract-'));
  try {
    const flag = archivePath.endsWith('.xz') ? '-xJf' : '-xzf';
    execFileSync('tar', [flag, archivePath, '-C', tmpDir], { stdio: 'pipe' });
    readDirectoryTree(tmpDir, files);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function applySiglumBundleEntries(manifest, bundles, files) {
  for (const [rawPath, entry] of Object.entries(manifest)) {
    const normalized = normalizeSnapshotPath(rawPath);
    if (!entry || typeof entry !== 'object') {
      throw new Error(`Invalid manifest entry for ${rawPath}`);
    }
    const bundleName = entry.bundle;
    if (!bundleName || !bundles.has(bundleName)) continue;

    const bundle = bundles.get(bundleName);
    const { start, end } = entry;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > bundle.byteLength
    ) {
      throw new Error(
        `Invalid byte range for ${rawPath} in bundle ${bundleName}: [${start}, ${end}) (bundle length ${bundle.byteLength})`,
      );
    }

    files.set(normalized, bundle.slice(start, end));
  }
}

function loadLocalSiglumBundleDir(dirPath, files) {
  const manifestPath = path.join(dirPath, 'file-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const bundleNames = new Set();
  for (const entry of Object.values(manifest)) {
    if (entry?.bundle) bundleNames.add(validateBundleName(entry.bundle));
  }

  const bundles = new Map();
  for (const name of bundleNames) {
    const gzPath = path.join(dirPath, `${name}.data.gz`);
    const rawPath = path.join(dirPath, `${name}.data`);
    if (fs.existsSync(gzPath)) {
      bundles.set(name, maybeGunzip(new Uint8Array(fs.readFileSync(gzPath)), { requireGzip: true }));
    } else if (fs.existsSync(rawPath)) {
      bundles.set(name, new Uint8Array(fs.readFileSync(rawPath)));
    } else {
      throw new Error(`Missing Siglum bundle data file for "${name}" in ${dirPath}`);
    }
  }

  applySiglumBundleEntries(manifest, bundles, files);
}

function computeSnapshotSha256(files) {
  const lines = [];
  for (const key of [...files.keys()].sort()) {
    lines.push(`${key}:${sha256Hex(files.get(key))}`);
  }
  return sha256Hex(Buffer.from(lines.join('\n'), 'utf8'));
}

export async function loadMacroSnapshot(inputs, options = {}) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error('At least one --macro-snapshot input is required');
  }

  const files = new Map();
  const idParts = [];

  for (const input of inputs) {
    if (input.startsWith('siglum:')) {
      const spec = input.slice('siglum:'.length);
      const hashIdx = spec.indexOf('#');
      if (hashIdx <= 0) {
        throw new Error(`Invalid siglum snapshot spec (expected siglum:<baseUrl>#<b1,b2>): ${input}`);
      }
      const baseUrl = spec.slice(0, hashIdx);
      const bundleNames = spec
        .slice(hashIdx + 1)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (bundleNames.length === 0) {
        throw new Error(`No bundle names specified in siglum snapshot spec: ${input}`);
      }
      const { manifest, manifestSha256, bundles } = await resolveSiglumBundleSet(
        baseUrl,
        bundleNames,
        options.cacheDir,
        options.fetchImpl,
        options.expectedManifestSha256 ?? '',
      );
      applySiglumBundleEntries(manifest, bundles, files);
      idParts.push(options.snapshotId ?? `siglum-${manifestSha256.slice(0, 16)}`);
      continue;
    }

    if (!fs.existsSync(input)) {
      throw new Error(`Macro snapshot input not found: ${input}`);
    }
    const stat = fs.statSync(input);
    if (stat.isDirectory()) {
      if (fs.existsSync(path.join(input, 'file-manifest.json'))) {
        loadLocalSiglumBundleDir(input, files);
      } else {
        readDirectoryTree(input, files);
      }
      idParts.push(path.basename(input));
    } else if (input.endsWith('.tar.gz') || input.endsWith('.tgz') || input.endsWith('.tar.xz')) {
      extractArchiveToMap(input, files);
      idParts.push(path.basename(input));
    } else {
      throw new Error(`Unsupported macro snapshot input format: ${input}`);
    }
  }

  if (options.texmfCnfPath) {
    files.set(TEXMF_CNF_DEST, new Uint8Array(fs.readFileSync(options.texmfCnfPath)));
  }
  if (options.languageDatPath) {
    files.set(LANGUAGE_DAT_DEST, new Uint8Array(fs.readFileSync(options.languageDatPath)));
  }
  if (options.languageDefPath) {
    files.set(LANGUAGE_DEF_DEST, new Uint8Array(fs.readFileSync(options.languageDefPath)));
  }

  if (!files.has(TEXMF_CNF_DEST)) {
    throw new Error(
      `Macro Snapshot is missing ${TEXMF_CNF_DEST}. Provide a snapshot containing it or pass --texmf-cnf.`,
    );
  }
  if (!options.allowMissingLanguageDat && !files.has(LANGUAGE_DAT_DEST)) {
    throw new Error(
      `Macro Snapshot is missing ${LANGUAGE_DAT_DEST}. Provide a snapshot containing it or pass --language-dat.`,
    );
  }

  const snapshotSha256 = computeSnapshotSha256(files);
  const snapshotId = options.snapshotId ?? idParts.join('+');

  return { files, snapshotId, snapshotSha256 };
}
