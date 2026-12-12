import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { metadataInput } from './input.js';
import type { Choices, CsvTable } from './input.js';
import { auditTableJoin as audit, safeJoin as join } from './join.js';

export type { AuditReport, Choices, Conflict, CsvTable, FlagCode, Metadata, SafeJoinResult } from './join.js';

export async function readTable(path: string, metadataPath?: string): Promise<CsvTable> {
  const fullPath = resolve(path);
  const bytes = await readFile(fullPath);
  const csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const metadata = metadataPath === undefined ? undefined :
    metadataInput.parse(JSON.parse(await readFile(metadataPath, 'utf8')));
  return { csv, path: fullPath, metadata };
}

function withAbsolutePath(table: CsvTable): CsvTable {
  return { ...table, path: resolve(table.path) };
}

export function auditTableJoin(left: CsvTable, right: CsvTable) {
  return audit(withAbsolutePath(left), withAbsolutePath(right));
}

export function safeJoin(left: CsvTable, right: CsvTable, choices?: Choices) {
  return join(withAbsolutePath(left), withAbsolutePath(right), choices);
}
