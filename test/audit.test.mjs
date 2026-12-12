import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { auditTableJoin, readTable } from '../dist-core/index.js';

const data = 'country,year,age_band,percent_total_population\nExampleia,2021,all ages,3\n';
const table = (csv = data, metadata) => ({ path: 'input.csv', csv, metadata });
const codes = (report) => report.flags.map(({ code }) => code);
const schema = JSON.parse(await readFile(new URL('../report.schema.json', import.meta.url)));
const validate = new Ajv2020({ strict: true }).compile(schema);

async function fixture(trap) {
  const left = await readTable(`examples/${trap}-left.csv`);
  const right = await readTable(`examples/${trap}-right.csv`);
  const report = auditTableJoin(left, right);
  assert.ok(validate(report), JSON.stringify(validate.errors));
  return report;
}

test('unit_mismatch identifies measure columns and data rows', async () => {
  const report = await fixture('unit-mismatch');
  const flag = report.flags.find(({ code }) => code === 'unit_mismatch');
  assert.deepEqual(flag.columns, {
    left: ['percent_total_population'], right: ['rate_per_1000_total_population'],
  });
  assert.deepEqual(flag.rows, { left: [1, 2], right: [1, 2] });
  assert.equal(flag.blocking, true);
  assert.match(flag.decision, /conversion/);
  assert.deepEqual(codes(report), ['unit_mismatch']);
});

test('denominator_mismatch distinguishes births from total population', async () => {
  const report = await fixture('denominator-mismatch');
  const flag = report.flags.find(({ code }) => code === 'denominator_mismatch');
  assert.match(flag.explanation, /births.*total population/);
  assert.deepEqual(flag.rows, { left: [1, 2], right: [1, 2] });
  const comparableUnits = auditTableJoin(table(), table(data.replace('total_population', 'births')));
  assert.deepEqual(codes(comparableUnits), ['denominator_mismatch']);
});

test('year_mismatch points to unshared years and keeps reference year in the key', async () => {
  const report = await fixture('year-mismatch');
  const flag = report.flags.find(({ code }) => code === 'year_mismatch');
  assert.deepEqual(flag.rows, { left: [1], right: [2] });
  assert.deepEqual(report.keyColumns, [
    { role: 'place', left: 'country', right: 'country' },
    { role: 'year', left: 'year', right: 'year' },
    { role: 'ageBand', left: 'age_band', right: 'age_band' },
  ]);
  assert.equal(report.candidateRowCount, 1);
});

test('non_nested_age_bins reports partially overlapping bins', async () => {
  const report = await fixture('non-nested-age-bins');
  const flag = report.flags.find(({ code }) => code === 'non_nested_age_bins');
  assert.match(flag.explanation, /15-24.*18-25/);
  assert.deepEqual(flag.columns, { left: ['age_band'], right: ['age_band'] });
  assert.deepEqual(flag.rows, { left: [1], right: [1] });
});

test('age_band_mismatch blocks unequal nested bands too', () => {
  const report = auditTableJoin(table(), table(data.replace('all ages', '15-24')));
  assert.ok(codes(report).includes('age_band_mismatch'));
  assert.ok(!codes(report).includes('non_nested_age_bins'));
});

test('geography_level_mismatch blocks country to region despite the same name', async () => {
  const report = await fixture('geography-level-mismatch');
  const flag = report.flags.find(({ code }) => code === 'geography_level_mismatch');
  assert.deepEqual(flag.columns, { left: ['country'], right: ['region'] });
  assert.equal(report.placeMatches[0].method, 'normalized');
});

test('unmatched_keys reports both unmatched names and their record numbers', async () => {
  const report = await fixture('unmatched-keys');
  const flag = report.flags.find(({ code }) => code === 'unmatched_keys');
  assert.deepEqual(report.unmatchedNames, {
    left: [{ name: 'Left Island', rows: [4] }], right: [{ name: 'Right Island', rows: [4] }],
  });
  assert.deepEqual(flag.rows, { left: [4], right: [4] });
  assert.equal(report.placeMatches[0].normalizedName, 'north quay');
  assert.equal(report.placeMatches[0].method, 'normalized');
});

test('transliteration_review identifies proposed accent and cross-script pairs', async () => {
  const report = await fixture('unmatched-keys');
  const matches = report.placeMatches.filter(({ method }) => method === 'transliterated');
  assert.deepEqual(matches.map(({ left, right }) => [left.name, right.name]),
    [['São Exemplo', 'Sao Exemplo'], ['Кедрово', 'Kedrovo']]);
  assert.equal(codes(report).filter((code) => code === 'transliteration_review').length, 2);
});

test('duplicate_keys flags the input rows before the join can fan out', async () => {
  const report = await fixture('duplicate-keys');
  assert.deepEqual(report.flags.find(({ code }) => code === 'duplicate_keys').rows, { left: [], right: [2, 3] });
});

test('metadata_unknown covers the exact records with a missing year', () => {
  const report = auditTableJoin(table(), table(data.replace('2021', '')));
  const flag = report.flags.find(({ code }) => code === 'metadata_unknown');
  assert.deepEqual(flag.rows, { left: [], right: [1] });
  assert.deepEqual(flag.columns, { left: [], right: ['year'] });
});

test('metadata_conflict flags a sidecar assertion that contradicts a CSV year', () => {
  const report = auditTableJoin(table(), table(data, { year: 2022 }));
  assert.match(report.flags.find(({ code }) => code === 'metadata_conflict').explanation, /contradicts/);
});

test('missing_place_column flags ambiguous aliases and respects an explicit key column', () => {
  const csv = 'country,city,year,age_band,percent_total_population\nExampleia,Sample City,2021,all ages,3\n';
  const noKey = auditTableJoin(table(), table(csv));
  assert.deepEqual(noKey.flags.find(({ code }) => code === 'missing_place_column').columns.right, ['country', 'city']);
  assert.deepEqual(codes(auditTableJoin(table(), table(csv, { placeColumn: 'country' }))), []);
});

test('invalid_place_key flags blank and punctuation-only names', () => {
  const report = auditTableJoin(table(), table(data.replace('Exampleia', '-')));
  assert.ok(codes(report).includes('invalid_place_key'));
  assert.ok(validate(report), JSON.stringify(validate.errors));
});

test('ambiguous_place_names blocks normalized and transliterated collisions', () => {
  const normalized = auditTableJoin(table(data + 'EXAMPLEIA,2020,all ages,4\n'), table());
  assert.ok(codes(normalized).includes('ambiguous_place_names'));
  const transliterated = auditTableJoin(table(data.replace('Exampleia', 'São') + 'Sáo,2021,all ages,4\n'),
    table(data.replace('Exampleia', 'Sao')));
  assert.ok(codes(transliterated).includes('ambiguous_place_names'));
  assert.equal(transliterated.placeMatches.length, 0);
});

test('empty_table and no_matching_rows flag a header-only CSV', () => {
  const report = auditTableJoin(table(), table(data.split('\n')[0] + '\n'));
  assert.ok(codes(report).includes('empty_table'));
  assert.ok(codes(report).includes('no_matching_rows'));
});

test('shared year and age sets still require overlapping place/year/age tuples', () => {
  const header = data.split('\n')[0];
  const left = table(`${header}\nExampleia,2021,all ages,3\nSampleland,2022,all ages,2\n`);
  const right = table(`${header}\nExampleia,2022,all ages,4\nSampleland,2021,all ages,5\n`);
  const report = auditTableJoin(left, right);
  assert.equal(report.candidateRowCount, 0);
  assert.deepEqual(codes(report), ['unmatched_keys', 'no_matching_rows']);
});

test('explicit metadata can supply a constant scope across both inputs', async () => {
  const example = await readTable('examples/explicit-metadata.csv', 'examples/explicit-metadata.json');
  const report = auditTableJoin(table(), example);
  assert.deepEqual(report.tables.right.year, ['2021']);
  assert.deepEqual(report.keyColumns[1], { role: 'year', left: 'year', right: null });
  assert.deepEqual(codes(report), ['unmatched_keys']);
  assert.ok(validate(report), JSON.stringify(validate.errors));
});

test('malformed CSV and unknown sidecar fields fail before auditing', () => {
  assert.throws(() => auditTableJoin(table(), table('a,b\n"bad')), /Cannot read CSV/);
  assert.throws(() => auditTableJoin(table(), table(data, { unrecognized: true })), /unrecognized/);
});

test('meaningful symbols in custom unit and denominator labels are preserved', () => {
  const left = table(data, { unit: 'µg/m³', denominator: 'population age < 18' });
  const right = table(data, { unit: 'µg-m³', denominator: 'population age > 18' });
  assert.deepEqual(codes(auditTableJoin(left, right)), ['unit_mismatch', 'denominator_mismatch']);
});

test('per-1,000 column names infer the full rate scale and preserve custom unit case', () => {
  const inferred = auditTableJoin(table(data.replace('percent_', 'rate_per_1_000_')), table());
  assert.deepEqual(inferred.tables.left.unit, ['per 1000']);
  assert.deepEqual(codes(inferred), ['unit_mismatch']);
  const custom = auditTableJoin(table(data, { unit: 'mW' }), table(data, { unit: 'MW' }));
  assert.deepEqual(codes(custom), ['unit_mismatch']);
});

test('mixed CSV record endings fail before replay generation', () => {
  const mixed = data + 'Sampleland,2021,all ages,2\r\n';
  assert.throws(() => auditTableJoin(table(), table(mixed)), /consistent line ending/);
});

test('spacing review proposes a unique name pair and conforms to the report schema', async () => {
  const left = await readTable('examples/survey.csv');
  const right = await readTable('examples/census.csv');
  const report = auditTableJoin(left, right);
  assert.ok(validate(report), JSON.stringify(validate.errors));
  const match = report.placeMatches.find(({ method }) => method === 'spacing');
  assert.deepEqual([match.left.name, match.right.name], ['Westport', 'West Port']);
  const flag = report.flags.find(({ code }) => code === 'spacing_review');
  assert.deepEqual(flag.rows, { left: [6], right: [6] });

  right.csv += 'Westport,2021,25–34,percent,total population,0.23\n';
  assert.ok(!codes(auditTableJoin(left, right)).includes('spacing_review'));
});
