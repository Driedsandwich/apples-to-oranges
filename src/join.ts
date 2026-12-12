import { SLUG } from './config.js';
import { inspect } from './audit.js';
import type { AuditReport, Conflict, FlagCode, RowPair } from './audit.js';
import { choicesInput, csvString, parseTable } from './input.js';
import type { Choices, CsvTable, Sides } from './input.js';
import { ageLabel, profile, rateScale, semanticLabel, yearLabel } from './profile.js';
import type { Profile } from './profile.js';
import { buildReplays, convertedValue } from './replay.js';
import type { Conversion } from './replay.js';

export type { Choices, CsvTable, Metadata } from './input.js';
export type { AuditReport, Conflict, FlagCode } from './audit.js';

function prepare(left: CsvTable, right: CsvTable): Sides<Profile> {
  return { left: profile(parseTable(left)), right: profile(parseTable(right)) };
}

export function auditTableJoin(left: CsvTable, right: CsvTable): AuditReport {
  return inspect(prepare(left, right)).report;
}

type Resolution = { report: AuditReport; openFlags: Conflict[]; choices: Choices };
export type SafeJoinResult = Resolution & (
  { status: 'blocked'; choiceErrors: string[] } |
  { status: 'joined'; joinedRowCount: number; artifacts: { csv: string; sql: string; python: string } }
);

function restrict(tables: Sides<Profile>, choices: Choices): Sides<Profile> {
  const year = choices.restrictYear === undefined ? undefined : yearLabel(choices.restrictYear);
  const age = choices.restrictAgeBand === undefined ? undefined : ageLabel(choices.restrictAgeBand);
  if (year === null) throw new Error('restrictYear must be a four-digit reference year.');
  if (age === null) throw new Error('restrictAgeBand must name a supported exact age band.');
  if (year === undefined && age === undefined) return tables;

  function scope(table: Profile): Profile {
    const rows = table.rows.filter(({ number }) => {
      const observation = table.observations.get(number)!;
      return (year === undefined || observation.year === year) && (age === undefined || observation.ageBand === age);
    });
    if (!rows.length) throw new Error(`The chosen scope has no rows in ${table.path}.`);
    return profile({ ...table, rows });
  }

  return { left: scope(tables.left), right: scope(tables.right) };
}

function makeConversion(report: AuditReport, tables: Sides<Profile>, choice: NonNullable<Choices['conversion']>): Conversion {
  const source = report.tables[choice.table];
  const target = report.tables[choice.table === 'left' ? 'right' : 'left'];
  const headers = tables[choice.table].headers;
  const sourceScale = source.unit.length === 1 ? rateScale(source.unit[0]) : null;
  const targetScale = target.unit.length === 1 ? rateScale(target.unit[0]) : null;
  if (sourceScale === null || targetScale === null ||
      source.denominator.length !== 1 || target.denominator.length !== 1 ||
      report.flags.some(({ code }) => code === 'metadata_conflict' || code === 'metadata_unknown')) {
    throw new Error('A conversion requires known rate units, verified base populations and unambiguous metadata.');
  }
  if (choice.valueColumn !== source.valueColumn) {
    throw new Error('Name the audited measure column in conversion.valueColumn. Set valueColumn in the sidecar if needed.');
  }
  const conversion = { table: choice.table, value: headers.indexOf(choice.valueColumn), sourceScale, targetScale };
  if (choice.kind === 'convert_unit') {
    if (source.denominator[0] !== target.denominator[0] || sourceScale === targetScale) {
      throw new Error('convert_unit requires different rate scales and a common base population.');
    }
    return conversion;
  }
  if (source.denominator[0] === target.denominator[0] || semanticLabel(choice.targetDenominator) !== target.denominator[0]) {
    throw new Error('rebase_rate requires different base populations and targetDenominator must match the other table.');
  }
  const sourcePopulation = headers.indexOf(choice.sourcePopulationColumn);
  const targetPopulation = headers.indexOf(choice.targetPopulationColumn);
  const table = tables[choice.table];
  const keyHeaders = [table.placeColumn, table.attributes.year.column, table.attributes.ageBand.column];
  if (sourcePopulation < 0 || targetPopulation < 0 ||
      new Set([conversion.value, sourcePopulation, targetPopulation]).size !== 3 ||
      keyHeaders.includes(headers[sourcePopulation]) || keyHeaders.includes(headers[targetPopulation])) {
    throw new Error('Name two distinct population columns in the converted table, separate from its measure and key columns.');
  }
  return { ...conversion, sourcePopulation, targetPopulation };
}

function joinedRows(
  tables: Sides<Profile>, pairs: RowPair[], conversion: Conversion | undefined,
): string[][] {
  const lookup = {
    left: new Map(tables.left.rows.map((row) => [row.number, row.cells])),
    right: new Map(tables.right.rows.map((row) => [row.number, row.cells])),
  };
  return pairs.map((pair) => {
    const row = [...lookup.left.get(pair.left)!, ...lookup.right.get(pair.right)!];
    if (conversion) {
      const cells = lookup[conversion.table].get(pair[conversion.table])!;
      try {
        row.push(convertedValue(cells, conversion));
      } catch (error) {
        throw new Error(`Conversion on the ${conversion.table} table, row ${pair[conversion.table]}: ${(error as Error).message}`);
      }
    }
    return row;
  });
}

export function safeJoin(left: CsvTable, right: CsvTable, inputChoices: Choices = {}): SafeJoinResult {
  const choices = choicesInput.parse(inputChoices);
  const original = prepare(left, right);
  let tables: Sides<Profile>;
  try {
    tables = restrict(original, choices);
  } catch (error) {
    const { report } = inspect(original);
    return { status: 'blocked', report, openFlags: report.flags, choices, choiceErrors: [(error as Error).message] };
  }

  const { report, pairs } = inspect(tables, choices.keepSeparate);
  const choiceErrors: string[] = [];
  const admitted = {
    transliteration_review: new Set<number>(),
    spacing_review: new Set<number>(),
  };
  for (const [method, selected, code] of [
    ['transliterated', choices.approveTransliteration, 'transliteration_review'],
    ['spacing', choices.approveSpacing, 'spacing_review'],
  ] as const) {
    const proposed = new Map(report.placeMatches.filter((match) => match.method === method)
      .map(({ left, right }) => [JSON.stringify([left.name, right.name]), left.rows[0]]));
    for (const pair of selected ?? []) {
      const row = proposed.get(JSON.stringify([pair.left, pair.right]));
      if (row === undefined) {
        const matchType = method === 'transliterated' ? 'transliteration' : 'spacing';
        choiceErrors.push(`No ${matchType} match in scope for ${JSON.stringify(pair.left)} and ${JSON.stringify(pair.right)}.`);
      } else {
        admitted[code].add(row);
      }
    }
  }

  const resolved = new Set<FlagCode>();
  if (choices.unmatched === 'drop') resolved.add('unmatched_keys');
  const { keepSeparate } = choices;
  if (keepSeparate?.unit) resolved.add('unit_mismatch');
  if (keepSeparate?.denominator) resolved.add('denominator_mismatch');
  if (keepSeparate?.year) resolved.add('year_mismatch');
  if (keepSeparate?.ageBand) {
    resolved.add('age_band_mismatch');
    resolved.add('non_nested_age_bins');
  }
  let conversion: Conversion | undefined;
  if (choices.conversion) {
    try {
      if (keepSeparate?.unit || keepSeparate?.denominator) {
        throw new Error('Choose either a conversion or separate source measures.');
      }
      conversion = makeConversion(report, tables, choices.conversion);
      resolved.add('unit_mismatch');
      if (choices.conversion.kind === 'rebase_rate') resolved.add('denominator_mismatch');
    } catch (error) {
      choiceErrors.push((error as Error).message);
    }
  }

  const openFlags = report.flags.filter(({ code, rows }) =>
    !resolved.has(code) && !((code === 'transliteration_review' || code === 'spacing_review') &&
      admitted[code].has(rows.left[0])));
  if (openFlags.length || choiceErrors.length) {
    return { status: 'blocked', report, openFlags, choices, choiceErrors };
  }

  const headers = [
    ...tables.left.headers.map((header) => `left.${header}`),
    ...tables.right.headers.map((header) => `right.${header}`),
  ];
  if (conversion) {
    const target = report.tables[conversion.table === 'left' ? 'right' : 'left'];
    const value = tables[conversion.table].headers[conversion.value];
    headers.push(`${SLUG}.${conversion.table}.${value} as ${target.unit[0]} of ${target.denominator[0]}`);
  }
  let rows: string[][];
  try {
    rows = joinedRows(tables, pairs, conversion);
  } catch (error) {
    const reopened = report.flags.filter(({ code }) => code === 'unit_mismatch' || code === 'denominator_mismatch');
    return { status: 'blocked', report, openFlags: reopened, choices, choiceErrors: [(error as Error).message] };
  }
  const constants: string[] = [];
  if (keepSeparate && Object.values(keepSeparate).some(Boolean)) {
    for (const side of ['left', 'right'] as const) {
      for (const field of ['unit', 'denominator', 'year', 'ageBand', 'geographyLevel'] as const) {
        const values = report.tables[side][field];
        if (tables[side].attributes[field].column === null && values.length === 1) {
          headers.push(`${SLUG}.${side}.${field}`);
          constants.push(values[0]);
        }
      }
    }
  }
  const artifacts = {
    csv: csvString(headers, rows.map((row) => [...row, ...constants])),
    ...buildReplays(tables, pairs, headers, conversion, constants),
  };
  return { status: 'joined', joinedRowCount: rows.length, report, openFlags, choices, artifacts };
}
