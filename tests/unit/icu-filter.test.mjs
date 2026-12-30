import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const FILTER_PATH = path.resolve(import.meta.dirname, '../../config/icu-filter.json');

test('lean core unicode filter uses valid ICU Data Build Tool schema and keeps required features', () => {
  const raw = fs.readFileSync(FILTER_PATH, 'utf8');
  const config = JSON.parse(raw);

  assert.equal(config.localeFilter?.filterType, 'locale');
  assert.deepEqual(config.localeFilter?.includelist, ['root']);

  const ff = config.featureFilters;
  assert.ok(ff && typeof ff === 'object', 'featureFilters must be an object');

  for (const excluded of [
    'coll_tree',
    'curr_tree',
    'zone_tree',
    'lang_tree',
    'region_tree',
    'unit_tree',
    'translit',
    'rbnf',
    'brkitr_dictionaries',
    'coll_ucadata',
    'stringprep',
    'unames',
  ]) {
    assert.equal(ff[excluded], 'exclude', `expected featureFilters.${excluded} to be 'exclude'`);
  }

  assert.equal(ff.brkitr_tree?.filterType, 'locale', 'brkitr_tree must keep root for ubrk_open(UBRK_LINE)');
  assert.deepEqual(ff.brkitr_tree?.includelist, ['root']);
  assert.notEqual(config.strategy, 'additive', 'ICU filter must not use additive strategy');
  for (const coreFeature of ['normalization', 'unorm2', 'ubidi', 'uprops', 'ucase']) {
    assert.notEqual(ff[coreFeature], 'exclude', `core feature ${coreFeature} must not be excluded`);
  }

  assert.equal(ff.cnvalias, 'include', 'cnvalias must be included for XeTeX');

  assert.equal(ff.brkitr_rules?.filterType, 'regex');
  assert.ok(Array.isArray(ff.brkitr_rules?.includelist));
  const brkPatterns = ff.brkitr_rules.includelist.map((p) => new RegExp(p));
  assert.ok(
    brkPatterns.some((re) => re.test('line')),
    'brkitr_rules must match line break rules (UAX #14)',
  );
  assert.ok(
    brkPatterns.some((re) => re.test('line_normal')),
    'brkitr_rules must match line_normal break rules',
  );
  for (const dict of ['cjdict', 'thaidict', 'khmerdict', 'laodict', 'burmesedict']) {
    assert.ok(!brkPatterns.some((re) => re.test(dict)), `brkitr_rules must not match ${dict}`);
  }
});

test('lean core unicode filter restricts conversion_mappings to common encodings', () => {
  const config = JSON.parse(fs.readFileSync(FILTER_PATH, 'utf8'));
  const cm = config.featureFilters?.conversion_mappings;

  assert.equal(cm?.filterType, 'regex');
  assert.ok(Array.isArray(cm?.includelist) && cm.includelist.length > 0);
  const patterns = cm.includelist.map((p) => new RegExp(p));
  const matches = (name) => patterns.some((re) => re.test(name));

  for (const required of ['iso-8859-1', 'iso-8859-15', 'windows-1252', 'ibm-850', 'macintosh']) {
    assert.ok(matches(required), `conversion_mappings must include ${required}`);
  }

  for (const excluded of ['ebcdic', 'ibm-1047', 'ibm-037', 'cjdict', 'thaidict', 'khmerdict', 'laodict', 'burmesedict']) {
    assert.ok(!matches(excluded), `conversion_mappings must exclude ${excluded}`);
  }
});
