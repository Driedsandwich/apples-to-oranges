import type { ParsedTable, Row } from './input.js';

export function words(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

export function semanticLabel(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[_\s]+/g, ' ').trim();
}

export function unitLabel(text: string): string {
  const label = semanticLabel(text);
  if (label === '%' || ['percent', 'percentage', 'pct', 'per cent', 'per 100'].includes(label)) {
    return 'percent';
  }
  if (['proportion', 'fraction', 'per 1'].includes(label)) return 'proportion';
  if (['count', 'counts', 'number'].includes(label)) return 'count';
  const rate = /^\s*per[\s_-]+(\d+|\d{1,3}(?:[ ,_]\d{3})+)\s*$/i.exec(text.normalize('NFKC'));
  if (rate) {
    const scale = Number(rate[1].replace(/[^0-9]/g, ''));
    if (scale === 100) return 'percent';
    if (scale === 1) return 'proportion';
    if (scale > 1 && scale <= 1_000_000) return `per ${scale}`;
  }
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function rateScale(unit: string): number | null {
  if (unit === 'percent') return 100;
  if (unit === 'proportion') return 1;
  if (!/^per \d+$/.test(unit)) return null;
  const scale = Number(unit.slice(4));
  return scale >= 1 && scale <= 1_000_000 ? scale : null;
}

export function ageLabel(text: string): string | null {
  const age = text.normalize('NFKC').toLowerCase().trim();
  if (/^all[ _-]?ages$/.test(age)) return 'all ages';
  const range = /^(\d{1,3})\s*(?:[-–—_]|to)\s*(\d{1,3})$/.exec(age);
  if (range) return Number(range[1]) <= Number(range[2]) ? `${+range[1]}-${+range[2]}` : null;
  const open = /^(\d{1,3})\s*\+$/.exec(age);
  if (open) return `${+open[1]}+`;
  const under = /^under (\d{1,3})$/.exec(age);
  if (under && +under[1] > 0) return `0-${+under[1] - 1}`;
  return /^\d{1,3}$/.test(age) ? `${+age}-${+age}` : null;
}

export function yearLabel(value: string | number): string | null {
  return /^[1-9]\d{3}$/.test(String(value).trim()) ? String(value).trim() : null;
}

const placeLevels = new Map<string, string>();
for (const [level, aliases] of Object.entries({
  country: ['country', 'nation'], state: ['state'], province: ['province'], county: ['county'],
  city: ['city', 'town'], municipality: ['municipality'], district: ['district'],
  region: ['region'], continent: ['continent'], postcode: ['postcode', 'postal code', 'zip code'],
  'census tract': ['census tract', 'tract'],
})) {
  for (const alias of aliases) {
    placeLevels.set(alias, level);
    placeLevels.set(`${alias} name`, level);
  }
}
const placeAliases = new Set([...placeLevels.keys(), 'place', 'place name', 'geo', 'geography', 'location', 'area']);

type Evidence = { column: string | null; values: Map<number, string | null>; problem: string | null };
type Attribute = 'unit' | 'denominator' | 'geographyLevel' | 'year' | 'ageBand';

export type Profile = ParsedTable & {
  placeColumn: string | null;
  inferredPlaceColumns: string[];
  valueColumn: string | null;
  attributes: Record<Attribute, Evidence>;
  observations: Map<number, { name: string; year: string | null; ageBand: string | null }>;
};

function cell(table: ParsedTable, row: Row, column: string | null): string {
  return column === null ? '' : row.cells[table.headers.indexOf(column)];
}

function only(columns: string[]): string | null {
  return columns.length === 1 ? columns[0] : null;
}

function collect(
  table: ParsedTable, column: string | null, declared: string | null | undefined,
  inferred: string | null, canonical: (value: string) => string | null, constant: boolean,
  alternatives: string[] = [],
): Evidence {
  const values = new Map<number, string | null>();
  const seen = new Set<string>();
  let problem: string | null = null;
  if (alternatives.length > 1 && column === null) {
    problem = `Several possible columns were found (${alternatives.join(', ')}).`;
  } else if (declared === null) {
    problem = 'The sidecar value is outside the supported format.';
  }
  for (const row of table.rows) {
    const observed = column === null ? undefined : canonical(cell(table, row, column));
    const value = observed === undefined ? declared ?? inferred : observed;
    values.set(row.number, value || null);
    if (value) seen.add(value);
    if (declared && observed && declared !== observed) {
      problem = 'The sidecar contradicts values in the CSV column.';
    }
  }
  if (constant && seen.size > 1) problem ??= 'The column contains more than one value for this attribute.';
  return { column, values, problem };
}

const measurePattern = /\b(pct|percent|percentage|proportion|fraction|rate|count|counts|per \d+)\b/;
const populationPattern = /\b(live births|births|total population)\b/;

export function profile(table: ParsedTable): Profile {
  const { headers, metadata } = table;
  const matching = (aliases: string[]) => headers.filter((header) => aliases.includes(words(header)));
  const placeCandidates = headers.filter((header) => placeAliases.has(words(header)));
  const placeColumn = metadata.placeColumn ?? only(placeCandidates);
  const years = matching(['year', 'survey year', 'reference year', 'data year']);
  const ages = matching(['age', 'age band', 'age group', 'age range']);
  const units = matching(['unit', 'units', 'measurement unit']);
  const denominators = matching(['denominator', 'base population', 'population base']);
  const geography = matching(['geography level', 'geographic level', 'geo level']);

  const excluded = new Set([...placeCandidates, ...years, ...ages, ...units, ...denominators, ...geography,
    placeColumn, metadata.yearColumn, metadata.ageBandColumn]);
  const others = headers.filter((header) => !excluded.has(header));
  const valueColumn = metadata.valueColumn ?? only(others.filter((header) =>
    measurePattern.test(words(header)) || header.normalize('NFKC').includes('%'))) ?? only(others);
  const measure = valueColumn ? words(valueColumn) : '';
  const measuredRate = /\bper \d+(?: \d+)*\b/.exec(measure)?.[0];
  const headerUnit = measuredRate && unitLabel(measuredRate);
  const measuredUnit = /\b(pct|percent|percentage|proportion|fraction|counts?)\b/.exec(measure)?.[0] ??
    (valueColumn?.normalize('NFKC').includes('%') ? 'percent' : null);
  const measuredYear = /\byear ([1-9]\d{3})\b/.exec(measure)?.[1] ?? null;
  const measuredAge = /\bage (all ages|\d{1,3} \d{1,3})\b/.exec(measure)?.[1]?.replace(/^(\d+) (\d+)$/, '$1-$2');
  const yearColumn = metadata.yearColumn ?? only(years);
  const ageBandColumn = metadata.ageBandColumn ?? only(ages);
  const roles = [placeColumn, yearColumn, ageBandColumn, valueColumn].filter((name) => name !== null);
  if (new Set(roles).size !== roles.length) {
    throw new Error(`${table.path} assigns multiple key or value roles to the same column.`);
  }
  const attributes = {
    unit: collect(table, only(units), metadata.unit && unitLabel(metadata.unit),
      headerUnit && rateScale(headerUnit) !== null ? headerUnit :
        measuredUnit ? unitLabel(measuredUnit) : null, unitLabel, true, units),
    denominator: collect(table, only(denominators), metadata.denominator && semanticLabel(metadata.denominator),
      measure.match(populationPattern)?.[0] ?? null, semanticLabel, true, denominators),
    geographyLevel: collect(table, only(geography), metadata.geographyLevel && semanticLabel(metadata.geographyLevel),
      placeColumn ? placeLevels.get(words(placeColumn)) ?? null : null, semanticLabel, true, geography),
    year: collect(table, yearColumn, metadata.year === undefined ? undefined : yearLabel(metadata.year),
      measuredYear, yearLabel, false, years),
    ageBand: collect(table, ageBandColumn, metadata.ageBand && ageLabel(metadata.ageBand),
      measuredAge ? ageLabel(measuredAge) : null, ageLabel, false, ages),
  };

  const observations: Profile['observations'] = new Map();
  for (const row of table.rows) {
    observations.set(row.number, {
      name: cell(table, row, placeColumn),
      year: attributes.year.values.get(row.number) ?? null,
      ageBand: attributes.ageBand.values.get(row.number) ?? null,
    });
  }
  return { ...table, placeColumn, inferredPlaceColumns: placeCandidates, valueColumn, attributes, observations };
}

export function attributeColumns(table: Profile, field: Attribute): string[] {
  const evidence = table.attributes[field];
  if (evidence.column) return [evidence.column];
  const column = field === 'geographyLevel' ? table.placeColumn : table.valueColumn;
  return column ? [column] : [];
}

export function ageContains(a: string, b: string): boolean {
  function bounds(label: string): [number, number] {
    if (label === 'all ages') return [0, Infinity];
    if (label.endsWith('+')) return [+label.slice(0, -1), Infinity];
    const [start, end] = label.split('-');
    return [+start, +end];
  }
  const [startA, endA] = bounds(a);
  const [startB, endB] = bounds(b);
  return startA <= startB && endA >= endB;
}
