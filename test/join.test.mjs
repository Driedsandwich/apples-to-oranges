import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import duckdb from '@duckdb/node-api';
import { parse } from 'csv-parse/sync';
import { readTable, safeJoin } from '../dist-core/index.js';

async function fixture(trap) {
  const left = await readTable(`examples/${trap}-left.csv`);
  const right = await readTable(`examples/${trap}-right.csv`);
  const choices = JSON.parse(await readFile(`examples/${trap}-choices.json`, 'utf8'));
  return { left, right, choices };
}

const records = (csv) => parse(csv);
const codes = (result) => result.openFlags.map(({ code }) => code);

test('safe join refuses a conflicting year until an explicit shared year is chosen', async () => {
  const { left, right, choices } = await fixture('year-mismatch');
  const blocked = safeJoin(left, right);
  assert.equal(blocked.status, 'blocked');
  assert.ok(codes(blocked).includes('year_mismatch'));
  assert.equal(blocked.artifacts, undefined);
  assert.equal(safeJoin(left, right, { restrictYear: 2022 }).status, 'blocked');
  const joined = safeJoin(left, right, choices);
  assert.equal(joined.status, 'joined');
  assert.deepEqual(records(joined.artifacts.csv).slice(1), [['Exampleia', '2021', 'all ages', '3', 'Exampleia', '2021', 'all ages', '4']]);
  assert.deepEqual(joined.choices, choices);
});

test('safe join restricts age scope to an explicitly selected exact shared band', async () => {
  const { left, right, choices } = await fixture('non-nested-age-bins');
  assert.ok(codes(safeJoin(left, right)).includes('non_nested_age_bins'));
  assert.equal(safeJoin(left, right, { restrictAgeBand: '18–25' }).status, 'blocked');
  assert.equal(safeJoin(left, right, choices).joinedRowCount, 1);
});

test('safe join requires both transliteration approvals and a decision on unmatched rows', async () => {
  const { left, right, choices } = await fixture('unmatched-keys');
  const unapproved = safeJoin(left, right, { unmatched: 'drop' });
  assert.deepEqual(codes(unapproved), ['transliteration_review', 'transliteration_review']);
  const partial = safeJoin(left, right, {
    unmatched: 'drop', approveTransliteration: [choices.approveTransliteration[0]],
  });
  assert.equal(partial.openFlags.length, 1);
  assert.deepEqual(partial.openFlags[0].rows, { left: [3], right: [3] });
  const unmatched = safeJoin(left, right, { approveTransliteration: choices.approveTransliteration });
  assert.deepEqual(codes(unmatched), ['unmatched_keys']);
  const stale = safeJoin(left, right, { ...choices, approveTransliteration: [{ left: 'Other', right: 'Pair' }] });
  assert.match(stale.choiceErrors[0], /No transliteration match/);
  const joined = safeJoin(left, right, choices);
  assert.equal(joined.joinedRowCount, 3);
  assert.deepEqual(records(joined.artifacts.csv).slice(1).map(([leftName]) => leftName),
    ['NORTH QUAY', 'São Exemplo', 'Кедрово']);
});

test('safe join rebases rates with both named population columns and an attestation', async () => {
  const { left, right, choices } = await fixture('denominator-mismatch');
  assert.equal(safeJoin(left, right).status, 'blocked');
  const result = safeJoin(left, right, choices);
  assert.equal(result.status, 'joined');
  const [headers, ...rows] = records(result.artifacts.csv);
  assert.match(headers.at(-1), /^apples-to-oranges\.left\..+ as percent of total population$/);
  assert.deepEqual(rows.map((row) => [row[3], row.at(-1)]), [['25', '0.100000'], ['10', '0.040000']]);
  const badDenominator = structuredClone(choices);
  badDenominator.conversion.targetDenominator = 'eligible voters';
  assert.match(safeJoin(left, right, badDenominator).choiceErrors[0], /targetDenominator/);
  const zero = { ...left, csv: left.csv.replace('800,20000', '800,0') };
  const blocked = safeJoin(zero, right, choices);
  assert.equal(blocked.status, 'blocked');
  assert.match(blocked.choiceErrors[0], /left table, row 1.*positive integers/);
  assert.ok(codes(blocked).includes('denominator_mismatch'));
  const unattested = structuredClone(choices);
  unattested.conversion.numeratorAppliesToTarget = false;
  assert.throws(() => safeJoin(left, right, unattested), /numeratorAppliesToTarget/);
});

test('safe join converts supported units when the base population matches', async () => {
  const { left, right, choices } = await fixture('unit-mismatch');
  const result = safeJoin(left, right, choices);
  assert.equal(result.status, 'joined');
  assert.deepEqual(records(result.artifacts.csv).slice(1).map((row) => row.at(-1)), ['3.000000', '2.000000']);
  assert.equal(safeJoin(left, right, { conversion: { ...choices.conversion, valueColumn: 'year' } }).status, 'blocked');
});

test('safe join blocks structural conflicts even after accepting unmatched rows', async () => {
  for (const trap of ['duplicate-keys', 'geography-level-mismatch']) {
    const left = await readTable(`examples/${trap}-left.csv`);
    const right = await readTable(`examples/${trap}-right.csv`);
    assert.equal(safeJoin(left, right, { unmatched: 'drop' }).status, 'blocked');
  }
});

test('DuckDB SQL and Python reproduce weighted, filtered and transliterated joins', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'apples-to-oranges-replay-'));
  t.after(() => rm(directory, { recursive: true }));
  const engine = await duckdb.DuckDBInstance.create(':memory:');
  const connection = await engine.connect();
  t.after(() => {
    connection.closeSync();
    engine.closeSync();
  });
  t.diagnostic(`DuckDB ${duckdb.version()}`);
  for (const trap of ['unit-mismatch', 'denominator-mismatch', 'year-mismatch', 'unmatched-keys']) {
    const { left, right, choices } = await fixture(trap);
    const joined = safeJoin(left, right, choices);
    assert.equal(joined.status, 'joined', trap);
    const expected = records(joined.artifacts.csv);
    const sql = await connection.runAndReadAll(joined.artifacts.sql);
    assert.deepEqual(sql.columnNames(), expected[0], trap);
    assert.deepEqual(sql.getRows(), expected.slice(1), trap);
    const python = join(directory, 'join.py');
    await writeFile(python, joined.artifacts.python);
    assert.deepEqual(records(execFileSync('python3', [python], { encoding: 'utf8' })), expected, trap);
  }
});

test('replays preserve quoted headers, unusual local paths, empty cells and multiline CSV', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'apples-to-oranges-csv-'));
  t.after(() => rm(directory, { recursive: true }));
  const source = join(directory, "example's [notes].csv");
  const other = join(directory, 'other.csv');
  const csv = '\uFEFFcountry,year,age_band,percent_total_population,"Observation ""note""",identifier\r\nExampleia,2021,all ages,0.001,"sample\r\nline",001\r\n\r\nSampleland,2021,all ages,1,,002\r\n';
  await writeFile(source, csv);
  await writeFile(other, csv);
  const joined = safeJoin(await readTable(source), await readTable(other));
  assert.equal(joined.status, 'joined');
  const expected = records(joined.artifacts.csv);
  const engine = await duckdb.DuckDBInstance.create(':memory:');
  const connection = await engine.connect();
  t.after(() => {
    connection.closeSync();
    engine.closeSync();
  });
  const sql = await connection.runAndReadAll(joined.artifacts.sql);
  assert.deepEqual(sql.columnNames(), expected[0]);
  assert.deepEqual(sql.getRows(), expected.slice(1));
  const python = join(directory, 'join.py');
  await writeFile(python, joined.artifacts.python);
  assert.deepEqual(records(execFileSync('python3', [python], { encoding: 'utf8' })), expected);

  await writeFile(other, csv.replace('0.001', '5.123'));
  await assert.rejects(connection.runAndReadAll(joined.artifacts.sql), /input changed/);
  const change = spawnSync('python3', [python], { encoding: 'utf8' });
  assert.notEqual(change.status, 0);
  assert.match(change.stderr, /input changed/);
});

test('CLI writes reports and artifacts only after choices resolve the blockers', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'apples-to-oranges-cli-'));
  t.after(() => rm(directory, { recursive: true }));
  const target = join(directory, 'output');
  const args = ['dist-core/cli.js', 'safe-join', 'examples/year-mismatch-left.csv',
    'examples/year-mismatch-right.csv', '--out-dir', target];
  const blocked = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(blocked.status, 2);
  assert.equal(JSON.parse(blocked.stdout).status, 'blocked');
  await assert.rejects(readFile(join(target, 'joined.csv')), { code: 'ENOENT' });
  const resolved = execFileSync(process.execPath, [...args, '--choices', 'examples/year-mismatch-choices.json'],
    { encoding: 'utf8' });
  assert.equal(JSON.parse(resolved).joinedRowCount, 1);
  assert.deepEqual(JSON.parse(await readFile(join(target, 'choices.json'), 'utf8')), { restrictYear: 2021 });
  assert.equal(records(await readFile(join(target, 'joined.csv'), 'utf8')).length, 2);
});

test('source-context comparison requires each decision and exact spelling approval', async () => {
  const left = await readTable('examples/survey.csv');
  const right = await readTable('examples/census.csv');
  const choices = JSON.parse(await readFile('examples/comparison-choices.json', 'utf8'));
  for (const field of Object.keys(choices.keepSeparate)) {
    const partial = structuredClone(choices);
    delete partial.keepSeparate[field];
    assert.equal(safeJoin(left, right, partial).status, 'blocked', field);
  }
  const { approveSpacing, ...pending } = choices;
  assert.deepEqual(codes(safeJoin(left, right, pending)), ['spacing_review']);
  const approved = safeJoin(left, right, choices);
  assert.equal(approved.joinedRowCount, 6);
  assert.deepEqual(approved.report.placeMatches.at(-1).left.name, approveSpacing[0].left);
  assert.match(approved.artifacts.csv, /2025,15–19.*2021,25–34/);
});

test('comparison blocks key relaxation that would pair more than one row', async () => {
  const left = await readTable('examples/survey.csv');
  const right = await readTable('examples/census.csv');
  right.csv += 'Ashford,2021,25–34,percent,total population,0.27\n';
  const choices = JSON.parse(await readFile('examples/comparison-choices.json', 'utf8'));
  const blocked = safeJoin(left, right, { ...choices, unmatched: 'drop' });
  assert.equal(blocked.status, 'blocked');
  assert.ok(blocked.openFlags.some((flag) => flag.code === 'duplicate_keys' && /comparison key/.test(flag.explanation)));
});
