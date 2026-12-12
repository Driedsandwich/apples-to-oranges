import { transliterate } from 'transliteration';
import { ageContains, attributeColumns, words } from './profile.js';
import type { Profile } from './profile.js';
import type { Choices, Sides } from './input.js';

export const flagCodes = [
  'unit_mismatch', 'denominator_mismatch', 'year_mismatch', 'non_nested_age_bins',
  'geography_level_mismatch', 'unmatched_keys', 'age_band_mismatch', 'metadata_unknown',
  'metadata_conflict', 'missing_place_column', 'invalid_place_key', 'ambiguous_place_names',
  'transliteration_review', 'spacing_review', 'duplicate_keys', 'empty_table', 'no_matching_rows',
] as const;
export type FlagCode = typeof flagCodes[number];
export type Conflict = {
  code: FlagCode;
  blocking: true;
  explanation: string;
  decision: string;
  columns: Sides<string[]>;
  rows: Sides<number[]>;
};
export type NameRows = { name: string; rows: number[] };
export type PlaceMatch = {
  left: NameRows;
  right: NameRows;
  method: 'normalized' | 'transliterated' | 'spacing';
  normalizedName: string;
};
type Attribute = keyof Profile['attributes'];
type TableReport = {
  path: string;
  rowCount: number;
  valueColumn: string | null;
  unit: string[];
  denominator: string[];
  geographyLevel: string[];
  year: string[];
  ageBand: string[];
};
export type AuditReport = {
  version: 1;
  tables: Sides<TableReport>;
  keyColumns: { role: 'place' | 'year' | 'ageBand'; left: string | null; right: string | null }[];
  placeMatches: PlaceMatch[];
  unmatchedNames: Sides<NameRows[]>;
  unmatchedRows: Sides<number[]>;
  candidateRowCount: number;
  flags: Conflict[];
};
export type RowPair = { left: number; right: number };
const sides = ['left', 'right'] as const;
const fields = ['unit', 'denominator', 'geographyLevel', 'year', 'ageBand'] as const;
const fieldLabels: Record<Attribute, string> = {
  unit: 'measurement unit', denominator: 'base population', geographyLevel: 'geography level',
  year: 'reference year', ageBand: 'age band',
};

function group<T>(items: Iterable<T>, key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const value = key(item);
    const bucket = groups.get(value);
    if (bucket) bucket.push(item);
    else groups.set(value, [item]);
  }
  return groups;
}

function sortedRows(rows: Iterable<number>): number[] {
  return [...new Set(rows)].sort((a, b) => a - b);
}

function collectRows(names: NameRows[]): number[] {
  return sortedRows(names.flatMap(({ rows }) => rows));
}

function tableReport(table: Profile): TableReport {
  const values = (field: Attribute) => [...new Set(
    [...table.attributes[field].values.values()].filter((value) => value !== null),
  )].sort();
  return {
    path: table.path, rowCount: table.rows.length, valueColumn: table.valueColumn,
    unit: values('unit'), denominator: values('denominator'), geographyLevel: values('geographyLevel'),
    year: values('year'), ageBand: values('ageBand'),
  };
}

function originalNames(table: Profile): NameRows[] {
  if (!table.placeColumn) return [];
  const groups = group(table.rows, (row) => table.observations.get(row.number)!.name);
  return [...groups].map(([name, rows]) => ({ name, rows: rows.map(({ number }) => number) }));
}

function observationKey(table: Profile, row: number, keep?: Choices['keepSeparate']): string {
  const { year, ageBand } = table.observations.get(row)!;
  return JSON.stringify([keep?.year ? null : year, keep?.ageBand ? null : ageBand]);
}

function formatValues(values: string[]): string {
  return values.map((value) => JSON.stringify(value)).join(', ');
}

export function inspect(tables: Sides<Profile>, keep?: Choices['keepSeparate']): { report: AuditReport; pairs: RowPair[] } {
  const descriptions = { left: tableReport(tables.left), right: tableReport(tables.right) };
  const allRows = { left: tables.left.rows.map(({ number }) => number), right: tables.right.rows.map(({ number }) => number) };
  const keyColumns: AuditReport['keyColumns'] = [
    { role: 'place', left: tables.left.placeColumn, right: tables.right.placeColumn },
    { role: 'year', left: tables.left.attributes.year.column, right: tables.right.attributes.year.column },
    { role: 'ageBand', left: tables.left.attributes.ageBand.column, right: tables.right.attributes.ageBand.column },
  ];
  const columnsFor = (...roles: AuditReport['keyColumns'][number]['role'][]): Sides<string[]> => ({
    left: keyColumns.filter(({ role }) => roles.includes(role)).flatMap(({ left }) => left ? [left] : []),
    right: keyColumns.filter(({ role }) => roles.includes(role)).flatMap(({ right }) => right ? [right] : []),
  });
  const flagColumns = (field: Attribute) => ({
    left: attributeColumns(tables.left, field), right: attributeColumns(tables.right, field),
  });
  const flags: Conflict[] = [];
  const flag = (code: FlagCode, explanation: string, decision: string, columns: Sides<string[]>, rows: Sides<number[]>) => {
    flags.push({ code, blocking: true, explanation, decision, columns, rows });
  };
  for (const side of sides) {
    const table = tables[side];
    const relevantRows = (rows: number[]) => ({ left: side === 'left' ? rows : [], right: side === 'right' ? rows : [] });
    if (table.rows.length === 0) {
      flag('empty_table', `The ${side} table has no data rows in scope.`,
        'Provide rows for the selected scope.', columnsFor('place', 'year', 'ageBand'), relevantRows([]));
    }
    if (!table.placeColumn) {
      const reason = table.inferredPlaceColumns.length ? 'has multiple possible place columns' : 'has no recognized place column';
      flag('missing_place_column', `The ${side} table ${reason}.`,
        `Set placeColumn in the ${side} sidecar to the header containing the place key.`,
        { left: side === 'left' ? table.inferredPlaceColumns : [], right: side === 'right' ? table.inferredPlaceColumns : [] },
        relevantRows(allRows[side]));
    }
    for (const field of fields) {
      const evidence = table.attributes[field];
      const missing = [...evidence.values].filter(([, value]) => value === null).map(([row]) => row);
      const columns = { left: [] as string[], right: [] as string[] };
      columns[side] = attributeColumns(table, field);
      if (evidence.problem) {
        flag('metadata_conflict', `The ${side} table has conflicting evidence about its ${fieldLabels[field]}. ${evidence.problem}`,
          'Correct the CSV or its sidecar so the attribute is unambiguous.', columns, relevantRows(allRows[side]));
      } else if (missing.length) {
        flag('metadata_unknown', `The ${side} table lacks a usable ${fieldLabels[field]} for these rows.`,
          `Supply verified ${fieldLabels[field]} information in the CSV or its sidecar.`, columns, relevantRows(missing));
      }
    }
  }

  for (const field of fields) {
    const left = descriptions.left[field];
    const right = descriptions.right[field];
    const variesByRow = field === 'year' || field === 'ageBand';
    if (sides.some((side) => tables[side].attributes[field].problem ||
        [...tables[side].attributes[field].values.values()].includes(null)) || !left.length || !right.length) continue;
    const onlyLeft = left.filter((value) => !right.includes(value));
    const onlyRight = right.filter((value) => !left.includes(value));
    if (!onlyLeft.length && !onlyRight.length) continue;
    const differingRows = variesByRow ? {
      left: allRows.left.filter((row) => onlyLeft.includes(tables.left.attributes[field].values.get(row)!)),
      right: allRows.right.filter((row) => onlyRight.includes(tables.right.attributes[field].values.get(row)!)),
    } : allRows;
    const explanation = `The left table uses ${formatValues(left)} for ${fieldLabels[field]}. The right table uses ${formatValues(right)}.`;
    if (field === 'ageBand') {
      const nonNested = left.some((a) => right.some((b) =>
        (onlyLeft.includes(a) || onlyRight.includes(b)) && !ageContains(a, b) && !ageContains(b, a)));
      flag(nonNested ? 'non_nested_age_bins' : 'age_band_mismatch', explanation +
        (nonNested ? ' Some bands differ and neither contains the other.' : ' Only identical bands can share a join key.'),
      'Choose an exact shared band with restrictAgeBand or obtain tables with matching age bands.',
      flagColumns(field), differingRows);
    } else {
      const policies = {
        unit: ['unit_mismatch', 'Choose a supported rate conversion or provide data with matching units.'],
        denominator: ['denominator_mismatch', 'Choose a supported rate rebasing with verified population columns or provide a common base population.'],
        geographyLevel: ['geography_level_mismatch', 'Provide data at a common geographic level or correct the declared levels.'],
        year: ['year_mismatch', 'Choose a shared reference year with restrictYear or obtain data for a common year.'],
      } as const;
      const [code, decision] = policies[field];
      flag(code, explanation, decision, flagColumns(field), differingRows);
    }
  }

  const names = { left: originalNames(tables.left), right: originalNames(tables.right) };
  const namesByWord = { left: group(names.left, (entry) => words(entry.name)), right: group(names.right, (entry) => words(entry.name)) };
  const placeColumns = columnsFor('place');
  const placeMatches: PlaceMatch[] = [];
  const paired = { left: new Set<string>(), right: new Set<string>() };
  const ambiguous = { left: new Set<string>(), right: new Set<string>() };
  const addMatch = (left: NameRows, right: NameRows, method: PlaceMatch['method'], normalizedName: string) => {
    placeMatches.push({ left, right, method, normalizedName });
    paired.left.add(left.name);
    paired.right.add(right.name);
  };

  for (const key of new Set([...namesByWord.left.keys(), ...namesByWord.right.keys()])) {
    const left = namesByWord.left.get(key) ?? [];
    const right = namesByWord.right.get(key) ?? [];
    const rows = { left: collectRows(left), right: collectRows(right) };
    if (!key) {
      flag('invalid_place_key', 'These rows have a blank or unusable place name.',
        'Correct the place keys in these rows.', placeColumns, rows);
    } else if (left.length > 1 || right.length > 1) {
      left.forEach(({ name }) => ambiguous.left.add(name));
      right.forEach(({ name }) => ambiguous.right.add(name));
      flag('ambiguous_place_names', `Several spellings normalize to ${JSON.stringify(key)} within one table.`,
        'Use consistent names or verified unique place codes.', placeColumns, rows);
    } else if (left.length && right.length) {
      addMatch(left[0], right[0], 'normalized', key);
    }
  }

  const fold = (entry: NameRows) => words(transliterate(words(entry.name)));
  const folded = { left: group(names.left, fold), right: group(names.right, fold) };
  for (const [key, left] of folded.left) {
    const right = folded.right.get(key);
    if (!key || !right) continue;
    const available = (side: 'left' | 'right', entry: NameRows) =>
      !paired[side].has(entry.name) && !ambiguous[side].has(entry.name);
    if (!left.some((entry) => available('left', entry)) || !right.some((entry) => available('right', entry))) continue;
    const rows = { left: collectRows(left), right: collectRows(right) };
    if (left.length !== 1 || right.length !== 1) {
      flag('ambiguous_place_names', `Transliteration produces several possible matches for ${JSON.stringify(key)}.`,
        'Use consistent names or verified unique place codes.', placeColumns, rows);
      continue;
    }
    addMatch(left[0], right[0], 'transliterated', key);
    flag('transliteration_review',
      `Transliteration suggests that ${JSON.stringify(left[0].name)} and ${JSON.stringify(right[0].name)} refer to the same place.`,
      'Verify the place identity and record the exact pair in approveTransliteration.', placeColumns, rows);
  }

  // Propose only a unique cross-source match after removing whitespace.
  // Already-paired names also count when checking for a collision.
  const compact = ({ name }: NameRows) => name.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  const compactNames = { left: group(names.left, compact), right: group(names.right, compact) };
  for (const [key, left] of compactNames.left) {
    const right = compactNames.right.get(key);
    if (left.length !== 1 || right?.length !== 1) continue;
    if (sides.some((side) => {
      const { name } = (side === 'left' ? left : right)[0];
      return !words(name) || paired[side].has(name) || ambiguous[side].has(name);
    })) continue;
    addMatch(left[0], right[0], 'spacing', key);
    flag('spacing_review',
      `Spacing suggests that ${JSON.stringify(left[0].name)} and ${JSON.stringify(right[0].name)} refer to the same place.`,
      'Verify the place identity and approve the exact spelling pair.',
      placeColumns, { left: left[0].rows, right: right[0].rows });
  }

  const observationColumns = columnsFor('place', 'year', 'ageBand');
  for (const side of sides) {
    for (const entry of names[side]) {
      for (const rows of group(entry.rows, (row) => observationKey(tables[side], row)).values()) {
        if (rows.length < 2) continue;
        flag('duplicate_keys',
          `The ${side} table repeats ${JSON.stringify(entry.name)} for the same year and age band.`,
          'Deduplicate or aggregate the observations with a verified method before joining.', observationColumns,
          { left: side === 'left' ? rows : [], right: side === 'right' ? rows : [] });
      }
    }
  }

  const pairs: RowPair[] = [];
  const observationsMatched = { left: new Set<number>(), right: new Set<number>() };
  for (const match of placeMatches) {
    const left = group(match.left.rows, (row) => observationKey(tables.left, row, keep));
    const right = group(match.right.rows, (row) => observationKey(tables.right, row, keep));
    for (const [key, leftRows] of left) {
      const rightRows = right.get(key);
      if (!rightRows) continue;
      leftRows.forEach((row) => observationsMatched.left.add(row));
      rightRows.forEach((row) => observationsMatched.right.add(row));
      if (leftRows.length === 1 && rightRows.length === 1) {
        pairs.push({ left: leftRows[0], right: rightRows[0] });
      } else if (keep?.year || keep?.ageBand) {
        flag('duplicate_keys', `The comparison key for ${JSON.stringify(match.left.name)} would pair more than one row on a side.`,
          'Select a narrower shared scope or use tables with one observation for each comparison key.',
          observationColumns, { left: leftRows, right: rightRows });
      }
    }
  }

  const unmatchedNames = {
    left: names.left.filter(({ name }) => !paired.left.has(name)),
    right: names.right.filter(({ name }) => !paired.right.has(name)),
  };
  const unmatchedRows = {
    left: allRows.left.filter((row) => !observationsMatched.left.has(row)),
    right: allRows.right.filter((row) => !observationsMatched.right.has(row)),
  };
  if (unmatchedRows.left.length || unmatchedRows.right.length) {
    flag('unmatched_keys', 'These rows lack a match on the selected observation key in the other table.',
    'Correct or align the keys, or explicitly choose unmatched: "drop" to omit these rows.',
    observationColumns, unmatchedRows);
  }
  if (!pairs.length) {
    flag('no_matching_rows', 'There are no unique candidate row pairs in scope.',
      'Provide tables with overlapping keys in the selected scope.', observationColumns, allRows);
  }
  pairs.sort((a, b) => a.left - b.left);
  return {
    report: {
      version: 1, tables: descriptions, keyColumns, placeMatches, unmatchedNames, unmatchedRows,
      candidateRowCount: pairs.length, flags,
    },
    pairs,
  };
}
