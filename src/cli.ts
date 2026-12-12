#!/usr/bin/env node
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { auditTableJoin, readTable, safeJoin } from './index.js';
import { choicesInput } from './input.js';
import { NAME, SLUG, TAGLINE } from './config.js';

const help = `${NAME}. ${TAGLINE}

Usage:
  ${SLUG} audit LEFT.csv RIGHT.csv [--left-meta FILE] [--right-meta FILE]
  ${SLUG} safe-join LEFT.csv RIGHT.csv --out-dir NEW_DIR [--left-meta FILE] [--right-meta FILE] [--choices FILE]
`;
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    options: {
      'left-meta': { type: 'string' },
      'right-meta': { type: 'string' },
      'choices': { type: 'string' },
      'out-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  if (values.help || !process.argv.slice(2).length) {
    process.stdout.write(help);
    return;
  }

  const [command, leftFile, rightFile] = positionals;
  if (positionals.length !== 3 || !['audit', 'safe-join'].includes(command)) throw new Error(help.trimEnd());
  if (command === 'audit' && (values.choices !== undefined || values['out-dir'] !== undefined)) {
    throw new Error('--choices and --out-dir are only used with safe-join.');
  }
  if (command === 'safe-join' && !values['out-dir']) throw new Error('safe-join requires --out-dir NEW_DIR.');

  const [left, right] = await Promise.all([
    readTable(leftFile, values['left-meta']),
    readTable(rightFile, values['right-meta']),
  ]);
  if (command === 'audit') {
    print(auditTableJoin(left, right));
    return;
  }
  const choices = values.choices === undefined ? undefined :
    choicesInput.parse(JSON.parse(await readFile(values.choices, 'utf8')));
  const result = safeJoin(left, right, choices);
  if (result.status === 'blocked') {
    print(result);
    process.exitCode = 2;
    return;
  }

  const directory = resolve(values['out-dir']!);
  const files = {
    'joined.csv': result.artifacts.csv,
    'join.duckdb.sql': result.artifacts.sql,
    'join.py': result.artifacts.python,
    'report.json': JSON.stringify(result.report, null, 2) + '\n',
    'choices.json': JSON.stringify(result.choices, null, 2) + '\n',
  };
  await mkdir(directory);
  const writes = await Promise.allSettled(Object.entries(files).map(([file, data]) =>
    writeFile(join(directory, file), data, { flag: 'wx' })));
  const failed = writes.find((write) => write.status === 'rejected');
  if (failed) {
    await rm(directory, { recursive: true });
    throw failed.reason;
  }
  print({ status: result.status, joinedRowCount: result.joinedRowCount, files: Object.keys(files).map((file) => join(directory, file)) });
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
