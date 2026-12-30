#!/usr/bin/env node
/**
 * Stage 5: Pre-compress .wasm and .fmt artifacts (Brotli-11, Gzip-9) and write
 * immutable dist/manifest.json with exact digests, sizes, and source provenance.
 */
import fs from 'node:fs';
import path from 'node:path';

import { buildManifest } from './lib/manifest-builder.mjs';
import { loadVersionsEnv } from './lib/siglum-cache.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function parseArgs(argv) {
  const args = {
    distDir: path.join(REPO_ROOT, 'dist'),
    release: process.env.GITHUB_REF_NAME || 'v0.0.0-dev',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dist') args.distDir = path.resolve(argv[++i]);
    else if (arg === '--release') args.release = argv[++i];
    else throw new Error(`Unknown flag: ${arg}`);
  }
  return args;
}

function listPatchFiles() {
  const patchesDir = path.join(REPO_ROOT, 'patches');
  if (!fs.existsSync(patchesDir)) return [];
  return fs
    .readdirSync(patchesDir)
    .filter((name) => name.endsWith('.patch'))
    .sort();
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const versions = loadVersionsEnv();
  const snapshotMetaPath = path.join(args.distDir, 'formats/snapshot-meta.json');
  if (!fs.existsSync(snapshotMetaPath)) {
    throw new Error(`Missing ${snapshotMetaPath}. Run scripts/04-dump-formats.mjs first.`);
  }
  const snapshotMeta = JSON.parse(fs.readFileSync(snapshotMetaPath, 'utf8'));

  const manifest = buildManifest({
    release: args.release,
    generatedAt: new Date().toISOString(),
    distDir: args.distDir,
    versions,
    patches: listPatchFiles(),
    snapshotMeta,
    writeCompressed: true,
  });

  const manifestPath = path.join(args.distDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Packaged ${manifestPath} for release ${manifest.release}`);
}

try {
  main();
} catch (err) {
  console.error(err);
  process.exit(1);
}
