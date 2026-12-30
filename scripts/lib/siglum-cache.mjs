import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

const DEFAULT_CACHE_DIR = path.resolve(import.meta.dirname, '../../.cache/siglum');

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function loadVersionsEnv(versionsPath = path.resolve(import.meta.dirname, '../../versions.env')) {
  const text = fs.readFileSync(versionsPath, 'utf8');
  const vars = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

const SAFE_BUNDLE_NAME_RE = /^[A-Za-z0-9._-]+$/;

export function validateBundleName(bundleName) {
  if (
    typeof bundleName !== 'string' ||
    !SAFE_BUNDLE_NAME_RE.test(bundleName) ||
    bundleName === '.' ||
    bundleName === '..' ||
    bundleName.includes('..')
  ) {
    throw new Error(`Invalid bundle name: ${JSON.stringify(bundleName)}`);
  }
  return bundleName;
}

export function maybeGunzip(bytes, { requireGzip = false } = {}) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const isGzip = buf.byteLength >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  if (requireGzip || isGzip) {
    if (!isGzip) {
      throw new Error(`Expected gzip-compressed stream (length ${buf.byteLength})`);
    }
    return new Uint8Array(gunzipSync(buf));
  }
  return buf;
}

export async function fetchWithCache(url, cacheDir = DEFAULT_CACHE_DIR, fetchImpl = globalThis.fetch, expectedSha256 = '') {
  const key = sha256Hex(Buffer.from(url, 'utf8'));
  const cachePath = path.join(cacheDir, key);

  if (fs.existsSync(cachePath)) {
    const cached = new Uint8Array(fs.readFileSync(cachePath));
    if (!expectedSha256 || sha256Hex(cached) === expectedSha256) {
      return cached;
    }
    fs.unlinkSync(cachePath);
  }

  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (expectedSha256) {
    const actual = sha256Hex(bytes);
    if (actual !== expectedSha256) {
      throw new Error(`SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`);
    }
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const tmpPath = `${cachePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, bytes);
  fs.renameSync(tmpPath, cachePath);
  return bytes;
}

export async function resolveSiglumBundleSet(
  baseUrl,
  bundleNames,
  cacheDir = DEFAULT_CACHE_DIR,
  fetchImpl = globalThis.fetch,
  expectedManifestSha256 = '',
) {
  const trimmedBase = baseUrl.replace(/\/+$/, '');
  const manifestBytes = await fetchWithCache(
    `${trimmedBase}/file-manifest.json`,
    cacheDir,
    fetchImpl,
    expectedManifestSha256,
  );
  const manifestSha256 = sha256Hex(manifestBytes);
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));

  const bundles = new Map();
  for (const name of bundleNames) {
    const safeName = validateBundleName(name);
    const raw = await fetchWithCache(`${trimmedBase}/${safeName}.data.gz`, cacheDir, fetchImpl);
    bundles.set(safeName, maybeGunzip(raw, { requireGzip: true }));
  }

  return { manifest, manifestSha256, bundles };
}
