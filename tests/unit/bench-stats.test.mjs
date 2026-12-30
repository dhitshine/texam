import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeMedian,
  computeTtfpProfiles,
  evaluateAcceptanceGate,
  formatMarkdownReport,
} from '../../bench/run-bench.mjs';

function makePassingReport() {
  return {
    release: 'v0.1.0-tl2026.20260301',
    runs: 5,
    warmup: 1,
    wireSize: {
      busytex: { rawBytes: 32_000_000, gzipBytes: 12_000_000, brotliBytes: 9_000_000 },
      pdftex: { rawBytes: 4_000_000, gzipBytes: 1_500_000, brotliBytes: 1_100_000 },
      xetexPlusXdvipdfmx: { rawBytes: 10_000_000, gzipBytes: 3_800_000, brotliBytes: 2_900_000 },
    },
    coldStart: {
      busytexMs: 420,
      pdftexMs: 65,
      xetexPlusXdvipdfmxMs: 180,
    },
    corpora: [
      {
        id: 'corpus-a-article',
        label: 'Corpus A (pdfLaTeX Article)',
        busytex: { pureCallMainMs: 310, e2eMultiPassMs: 520 },
        texam: { pureCallMainMs: 260, e2eMultiPassMs: 390 },
      },
      {
        id: 'corpus-b-heavy-paper',
        label: 'Corpus B (pdfLaTeX Multi-Pass + BibTeX8)',
        busytex: { pureCallMainMs: 920, e2eMultiPassMs: 1650 },
        texam: { pureCallMainMs: 780, e2eMultiPassMs: 1200 },
      },
      {
        id: 'corpus-c-xelatex-unicode',
        label: 'Corpus C (XeLaTeX + xdvipdfmx)',
        busytex: { pureCallMainMs: 640, e2eMultiPassMs: 1050 },
        texam: { pureCallMainMs: 580, e2eMultiPassMs: 880 },
      },
    ],
  };
}

test('computeMedian handles odd and even sample counts without mutating input', () => {
  const odd = [30, 10, 20];
  assert.equal(computeMedian(odd), 20);
  assert.deepEqual(odd, [30, 10, 20]);

  const even = [40, 10, 30, 20];
  assert.equal(computeMedian(even), 25);
  assert.deepEqual(even, [40, 10, 30, 20]);

  assert.throws(() => computeMedian([]), /empty/i);
});

test('evaluateAcceptanceGate passes when pdftex is smaller and all e2e/cold-start metrics match or beat busytex', () => {
  const result = evaluateAcceptanceGate(makePassingReport());
  assert.equal(result.passed, true);
  assert.deepEqual(result.failures, []);
});

test('evaluateAcceptanceGate fails when pdftex brotli size is not smaller than busytex', () => {
  const report = makePassingReport();
  report.wireSize.pdftex.brotliBytes = report.wireSize.busytex.brotliBytes;
  const result = evaluateAcceptanceGate(report);
  assert.equal(result.passed, false);
  assert.ok(result.failures.some((msg) => /brotli/i.test(msg)));
});

test('evaluateAcceptanceGate fails when any corpus e2e multi-pass time regresses beyond tolerance', () => {
  const report = makePassingReport();
  report.corpora[1].texam.e2eMultiPassMs = 1700;
  const strict = evaluateAcceptanceGate(report);
  assert.equal(strict.passed, false);
  assert.ok(strict.failures.some((msg) => /corpus-b-heavy-paper/i.test(msg)));

  const relaxed = evaluateAcceptanceGate(report, { tolerance: 1.05 });
  assert.equal(relaxed.passed, true);
});

test('evaluateAcceptanceGate fails when xetex+xdvipdfmx cold start regresses beyond tolerance', () => {
  const report = makePassingReport();
  report.coldStart.xetexPlusXdvipdfmxMs = 500;
  const result = evaluateAcceptanceGate(report);
  assert.equal(result.passed, false);
  assert.ok(result.failures.some((msg) => /xetex.*cold start/i.test(msg)));
});

test('formatMarkdownReport emits comparison table covering wire size, cold start, pure callMain, and e2e multi-pass', () => {
  const report = makePassingReport();
  report.wireSize.xdvipdfmx = { rawBytes: 1_000_000, gzipBytes: 400_000, brotliBytes: 320_000 };
  report.wireSize.bibtex8 = { rawBytes: 300_000, gzipBytes: 95_000, brotliBytes: 75_000 };
  report.coldStart.xdvipdfmxMs = 15;
  report.coldStart.bibtex8Ms = 10;
  report.ttfp = computeTtfpProfiles({
    wireSize: report.wireSize,
    coldStart: report.coldStart,
    firstCompile: { busytexMs: 520, texamMs: 390 },
  });
  report.memory = {
    singleInstance: {
      busytex: { deltaRssBytes: 100_000_000 },
      pdftex: { deltaRssBytes: 10_000_000 },
      xetex: { deltaRssBytes: 20_000_000 },
      xdvipdfmx: { deltaRssBytes: 6_000_000 },
      bibtex8: { deltaRssBytes: 4_000_000 },
    },
    fourInstances: {
      busytex: { deltaRssBytes: 180_000_000 },
      pdftex: { deltaRssBytes: 22_000_000 },
      xetex: { deltaRssBytes: 45_000_000 },
      xdvipdfmx: { deltaRssBytes: 11_000_000 },
      bibtex8: { deltaRssBytes: 10_000_000 },
    },
  };
  const md = formatMarkdownReport(report);
  assert.match(md, /Wire Size/i);
  assert.match(md, /Cold Start/i);
  assert.match(md, /Time-to-First-PDF/i);
  assert.match(md, /Memory Footprint/i);
  assert.match(md, /Pure `callMain\(\)`/i);
  assert.match(md, /E2E Multi-Pass/i);
  assert.match(md, /corpus-a-article/);
  assert.match(md, /corpus-b-heavy-paper/);
  assert.match(md, /corpus-c-xelatex-unicode/);
  assert.match(md, /bibtex8/);
});

test('computeTtfpProfiles accurately computes download + cold start + compile time', () => {
  const profiles = computeTtfpProfiles({
    wireSize: {
      busytex: { brotliBytes: 8_000_000 },
      pdftex: { brotliBytes: 500_000 },
    },
    coldStart: { busytexMs: 30, pdftexMs: 5 },
    firstCompile: { busytexMs: 200, texamMs: 180 },
  });
  assert.equal(profiles.length, 3);
  const fast4g = profiles.find((p) => p.id === 'fast-4g');
  // 10 Mbps = 1,250 bytes/ms -> 8,000,000 / 1250 = 6400 ms; 500,000 / 1250 = 400 ms
  assert.equal(fast4g.busytexDownloadMs, 6400);
  assert.equal(fast4g.texamDownloadMs, 400);
  assert.equal(fast4g.busytexTotalMs, 6630);
  assert.equal(fast4g.texamTotalMs, 585);
  assert.ok(fast4g.speedup > 11);
});
