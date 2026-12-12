import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { NAME } from './config.js';
import type { RowPair } from './audit.js';
import type { ParsedTable, Side, Sides } from './input.js';

export type Conversion = {
  table: Side;
  value: number;
  sourceScale: number;
  targetScale: number;
  sourcePopulation?: number;
  targetPopulation?: number;
};

const precision = 1_000_000n;

export function convertedValue(cells: string[], conversion: Conversion): string {
  function population(column: number | undefined): bigint {
    if (column === undefined) return 1n;
    const text = cells[column];
    if (!/^[0-9]{1,13}$/.test(text) || BigInt(text) < 1n || BigInt(text) > 1_000_000_000_000n) {
      throw new Error('Population counts must be positive integers up to 1,000,000,000,000.');
    }
    return BigInt(text);
  }

  const text = cells[conversion.value];
  if (!/^[0-9]{1,10}(?:\.[0-9]{1,6})?$/.test(text)) {
    throw new Error('Rates must be non-negative plain decimals with up to ten integer digits and six decimal places.');
  }
  const [whole, fraction = ''] = text.split('.');
  const micros = BigInt(whole) * precision + BigInt(fraction.padEnd(6, '0'));
  const numerator = micros * BigInt(conversion.targetScale) * population(conversion.sourcePopulation);
  const denominator = BigInt(conversion.sourceScale) * population(conversion.targetPopulation);
  const rounded = (numerator + denominator / 2n) / denominator;
  return `${rounded / precision}.${String(rounded % precision).padStart(6, '0')}`;
}

type ReplaySource = { path: string; sha256: string; columns: number };

function sourceInfo(table: ParsedTable): ReplaySource {
  return { path: table.path, sha256: bytesToHex(sha256(new TextEncoder().encode(table.csv))), columns: table.headers.length };
}

const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const inputColumn = (index: number) => `c${index}`;

function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(''));
}

function sqlSource(source: ReplaySource): string {
  const names = Array.from({ length: source.columns }, (_, index) => literal(inputColumn(index)));
  const types = names.map((name) => `${name}: 'VARCHAR'`).join(', ');
  return `SELECT *
  FROM read_csv(${literal(source.path)}, header = true, auto_detect = false,
    delim = ',', quote = '"', escape = '"', parallel = false,
    columns = {${types}}, force_not_null = [${names.join(', ')}]) WITH ORDINALITY`;
}

function sqlConversion(conversion: Conversion): string {
  const column = (index: number) => `${identifier(conversion.table)}.${identifier(inputColumn(index))}`;
  const population = (index: number | undefined) => index === undefined ? '1::HUGEINT' : `CAST(${column(index)} AS HUGEINT)`;
  const n = `(CAST(${column(conversion.value)} AS DECIMAL(16, 6)) * 1000000)::HUGEINT`;
  const numerator = `(${n} * ${conversion.targetScale}::HUGEINT * ${population(conversion.sourcePopulation)})`;
  const denominator = `(${conversion.sourceScale}::HUGEINT * ${population(conversion.targetPopulation)})`;
  const rounded = `((${numerator} + ${denominator} // 2) // ${denominator})`;
  return `concat((${rounded} // 1000000)::VARCHAR, '.', lpad((${rounded} % 1000000)::VARCHAR, 6, '0'))`;
}

export function buildReplays(
  tables: Sides<ParsedTable>, pairs: RowPair[], headers: string[], conversion: Conversion | undefined, constants: string[],
): { sql: string; python: string } {
  const sources = { left: sourceInfo(tables.left), right: sourceInfo(tables.right) };
  const sides = ['left', 'right'] as const;
  const check = (side: Side) => {
    const source = sources[side];
    const path = literal(source.path);
    return `coalesce((SELECT sha256("content") FROM read_blob(${path}) WHERE "filename" = ${path}), '') = ${literal(source.sha256)}`;
  };
  const fields = sides.flatMap((side) => tables[side].headers.map((_, index) =>
    `${identifier(side)}.${identifier(inputColumn(index))}`));
  if (conversion) fields.push(sqlConversion(conversion));
  fields.push(...constants.map(literal));
  const selected = fields.map((field, index) => `${field} AS ${identifier(`o${index}`)}`).join(',\n    ');
  const output = headers.map((header, index) => `${identifier(`o${index}`)} AS ${identifier(header)}`).join(',\n  ');
  const approved = pairs.map(({ left, right }) => `(${left}, ${right})`).join(',\n    ');
  const failure = fields.slice(1).map(() => 'NULL').join(', ');
  const sql = `-- ${NAME} replay. The reviewed CSV files and record pairs are pinned.
WITH "verified" AS MATERIALIZED (
  SELECT (${check('left')})
     AND (${check('right')}) AS "matches"
),
"left_csv" AS (
  ${sqlSource(sources.left)}
),
"right_csv" AS (
  ${sqlSource(sources.right)}
),
"approved"("left_row", "right_row") AS (
  VALUES
    ${approved}
),
"joined" AS (
  SELECT "approved"."left_row" AS "row_order",
    ${selected}
  FROM "approved"
  JOIN "left_csv" AS "left" ON "left"."ordinality" = "approved"."left_row"
  JOIN "right_csv" AS "right" ON "right"."ordinality" = "approved"."right_row"
  CROSS JOIN "verified"
  WHERE "verified"."matches"
  UNION ALL
  SELECT 0, error(${literal(NAME + ' input changed. Audit the files again.')}), ${failure}
  FROM "verified"
  WHERE NOT "verified"."matches"
)
SELECT
  ${output}
FROM "joined"
ORDER BY "row_order";
`;
  const plan = base64(JSON.stringify({ sources, pairs, headers, conversion, constants }));
  const python = `#!/usr/bin/env python3
"""Replay the reviewed join with the Python standard library."""
import base64
import csv
import hashlib
import io
import json
from pathlib import Path
import sys

plan = json.loads(base64.b64decode("${plan}"))

def read_source(source):
    data = Path(source["path"]).read_bytes()
    if hashlib.sha256(data).hexdigest() != source["sha256"]:
        raise SystemExit(${JSON.stringify(NAME + " input changed. Audit the files again.")})
    stream = io.StringIO(data.decode("utf-8-sig"), newline="")
    records = [row for row in csv.reader(stream, strict=True) if row]
    return records[1:]

def convert(cells, choice):
    whole, _, fraction = cells[choice["value"]].partition(".")
    micros = int(whole) * 1_000_000 + int(fraction.ljust(6, "0"))
    source = int(cells[choice["sourcePopulation"]]) if "sourcePopulation" in choice else 1
    target = int(cells[choice["targetPopulation"]]) if "targetPopulation" in choice else 1
    numerator = micros * choice["targetScale"] * source
    denominator = choice["sourceScale"] * target
    rounded = (numerator + denominator // 2) // denominator
    return f"{rounded // 1_000_000}.{rounded % 1_000_000:06d}"

def main():
    inputs = {side: read_source(source) for side, source in plan["sources"].items()}
    sys.stdout.reconfigure(encoding="utf-8", newline="")
    writer = csv.writer(sys.stdout, lineterminator="\\r\\n")
    writer.writerow(plan["headers"])
    for pair in plan["pairs"]:
        rows = {side: inputs[side][pair[side] - 1] for side in inputs}
        output = rows["left"] + rows["right"]
        if choice := plan.get("conversion"):
            output.append(convert(rows[choice["table"]], choice))
        writer.writerow(output + plan["constants"])

if __name__ == "__main__":
    main()
`;
  return { sql, python };
}
