import { parse } from 'csv-parse/sync';
import { z } from 'zod';

const label = z.string().min(1).refine((value) => value.trim().length > 0, 'Enter a nonblank string');
export const yearInput = z.union([z.number().int().min(1000).max(9999), z.string().regex(/^\d{4}$/)]);

export const metadataInput = z.strictObject({
  unit: label.optional(),
  denominator: label.optional(),
  year: yearInput.optional(),
  ageBand: label.optional(),
  geographyLevel: label.optional(),
  placeColumn: label.optional(),
  yearColumn: label.optional(),
  ageBandColumn: label.optional(),
  valueColumn: label.optional(),
});

const conversionInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('convert_unit'), table: z.enum(['left', 'right']), valueColumn: label }),
  z.strictObject({
    kind: z.literal('rebase_rate'),
    table: z.enum(['left', 'right']),
    valueColumn: label,
    sourcePopulationColumn: label,
    targetPopulationColumn: label,
    targetDenominator: label,
    numeratorAppliesToTarget: z.literal(true),
    rationale: label,
  }),
]);

const choiceFields = {
  restrictYear: yearInput.optional(),
  restrictAgeBand: label.optional(),
  approveTransliteration: z.array(z.strictObject({ left: label, right: label })).optional(),
  approveSpacing: z.array(z.strictObject({ left: label, right: label })).optional(),
  unmatched: z.literal('drop').optional(),
  keepSeparate: z.strictObject({
    unit: z.literal(true).optional(),
    denominator: z.literal(true).optional(),
    year: z.literal(true).optional(),
    ageBand: z.literal(true).optional(),
  }).optional(),
  conversion: conversionInput.optional(),
};
export const choicesInput = z.strictObject(choiceFields);

export type Metadata = z.infer<typeof metadataInput>;
export type Choices = z.infer<typeof choicesInput>;
export type CsvTable = { csv: string; path: string; metadata?: Metadata };
export type Side = 'left' | 'right';
export type Sides<T> = Record<Side, T>;
export type Row = { number: number; cells: string[] };
export type ParsedTable = {
  path: string;
  csv: string;
  headers: string[];
  rows: Row[];
  metadata: Metadata;
};

export function parseTable(input: CsvTable): ParsedTable {
  const { path } = input;
  if (input.csv.includes('\0')) throw new Error(`${path} contains a NUL character.`);
  const bytes = new TextEncoder().encode(input.csv);
  let endOfPreviousRecord = input.csv.startsWith('\uFEFF') ? 3 : 0;
  let lineEnding: string | undefined;
  let records: string[][];
  try {
    records = parse(input.csv, {
      bom: true,
      record_delimiter: ['\r\n', '\n', '\r'],
      relax_column_count: true,
      on_record(record: string[], context: { bytes: number }) {
        const end = context.bytes;
        const previous = endOfPreviousRecord;
        endOfPreviousRecord = end;
        const last = bytes[end - 1];
        const ending = last === 10 ? (end - previous >= 2 && bytes[end - 2] === 13 ? '\r\n' : '\n') :
          last === 13 ? '\r' : '';
        if (ending) {
          if (lineEnding !== undefined && lineEnding !== ending) {
            throw new Error('Use a consistent line ending between CSV records for DuckDB replay.');
          }
          lineEnding = ending;
        }
        return end - previous === ending.length ? null : record;
      },
    });
  } catch (error) {
    throw new Error(`Cannot read CSV records from ${path}: ${(error as Error).message}`);
  }
  const [headers, ...body] = records;
  if (!headers?.length || headers.some((header) => !header.trim()) ||
      new Set(headers.map((header) => header.toLowerCase())).size !== headers.length) {
    throw new Error(`${path} needs nonblank header names unique without regard to case.`);
  }
  const badRow = body.findIndex((record) => record.length !== headers.length);
  if (badRow !== -1) throw new Error(`${path}: record ${badRow + 1} has a different number of fields than the header.`);
  const metadata = metadataInput.parse(input.metadata ?? {});
  for (const field of ['placeColumn', 'yearColumn', 'ageBandColumn', 'valueColumn'] as const) {
    const name = metadata[field];
    if (name !== undefined && !headers.includes(name)) {
      throw new Error(`${path}: ${field} must name an existing header. Received ${JSON.stringify(name)}.`);
    }
  }
  const roleColumns = [metadata.placeColumn, metadata.yearColumn, metadata.ageBandColumn, metadata.valueColumn]
    .filter((column) => column !== undefined);
  if (new Set(roleColumns).size !== roleColumns.length) {
    throw new Error(`${path} assigns multiple key or value roles to the same column.`);
  }
  return {
    path, csv: input.csv, headers, metadata,
    rows: body.map((cells, index) => ({ number: index + 1, cells })),
  };
}

export function csvString(headers: string[], rows: string[][]): string {
  const quote = (cell: string) => /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  return [headers, ...rows].map((row) => row.map(quote).join(',')).join('\n') + '\n';
}
