import { rateScale } from '../profile.js';
import type { AuditReport, Choices, Conflict, FlagCode, SafeJoinResult } from '../join.js';

const labels: Record<FlagCode, string> = {
  unit_mismatch: 'Unit', denominator_mismatch: 'Denominator', year_mismatch: 'Year',
  non_nested_age_bins: 'Age band', age_band_mismatch: 'Age band',
  geography_level_mismatch: 'Geography level', unmatched_keys: 'Unmatched rows',
  metadata_unknown: 'Missing metadata', metadata_conflict: 'Conflicting metadata',
  missing_place_column: 'Place column', invalid_place_key: 'Invalid place key',
  ambiguous_place_names: 'Ambiguous place names', transliteration_review: 'Place name',
  spacing_review: 'Place name', duplicate_keys: 'Duplicate keys',
  empty_table: 'Empty table', no_matching_rows: 'No matching rows',
};
const fields = {
  unit_mismatch: 'unit', denominator_mismatch: 'denominator', year_mismatch: 'year',
  age_band_mismatch: 'ageBand', non_nested_age_bins: 'ageBand',
  geography_level_mismatch: 'geographyLevel',
} as const;
const retained = {
  unit: 'Keep source units', denominator: 'Keep source measures separate',
  year: 'Keep source years', ageBand: 'Keep source age bands',
};
type Side = 'left' | 'right';
export type Option = { label: string; id: string; choice?: Choices; rebase?: Side };
export type Decision = { option: Option; choice: Choices };
export type ReviewRow = {
  key: string;
  label: string;
  values: Record<Side, string>;
  note: string;
  flag: Conflict;
  options: Option[];
};

export function formatUnit(value: string): string {
  return /^per \d+$/.test(value) ? `Per ${Number(value.slice(4)).toLocaleString('en-US')}` :
    value === 'percent' ? 'Percent' : value;
}

export const formatAge = (value: string) => value.replace(/^(\d+)-(\d+)$/, '$1–$2');
const list = (values: string[]) => values.join(' and ') || 'Unknown';

function shared(report: AuditReport, field: 'ageBand' | 'year'): string[] {
  return report.tables.left[field].filter((value) => report.tables.right[field].includes(value));
}

export function names(report: AuditReport, side: Side): string[] {
  return [...report.placeMatches.map((match) => match[side]), ...report.unmatchedNames[side]]
    .sort((a, b) => a.rows[0] - b.rows[0]).map(({ name }) => name).filter(Boolean);
}

function matchFor(flag: Conflict, report: AuditReport) {
  if (flag.code !== 'spacing_review' && flag.code !== 'transliteration_review') return undefined;
  const method = flag.code === 'spacing_review' ? 'spacing' : 'transliterated';
  return report.placeMatches.find((match) => match.method === method && match.left.rows[0] === flag.rows.left[0]);
}

function optionsFor(flag: Conflict, report: AuditReport): Option[] {
  const field = fields[flag.code as keyof typeof fields];
  const options: Option[] = [];
  const offer = (id: string, label: string, choice: Choices) => options.push({ id, label, choice });
  switch (field) {
    case 'year':
      for (const year of shared(report, field)) offer(`year-${year}`, `Use shared year ${year}`, { restrictYear: year });
      break;
    case 'ageBand':
      for (const age of shared(report, field)) offer(`age-${age}`, `Use shared age band ${formatAge(age)}`, { restrictAgeBand: age });
      break;
    case 'unit':
    case 'denominator': {
      const { left, right } = report.tables;
      const rates = [left, right].every((table) => table.unit.length === 1 && rateScale(table.unit[0]) !== null
        && table.denominator.length === 1) &&
        !report.flags.some(({ code }) => code === 'metadata_unknown' || code === 'metadata_conflict');
      const sameDenominator = left.denominator[0] === right.denominator[0];
      if (rates) {
        for (const side of ['left', 'right'] as const) {
          const column = report.tables[side].valueColumn;
          if (column === null) continue;
          const name = side === 'left' ? 'first' : 'second';
          if (field === 'unit' && sameDenominator) {
            offer(`convert-${side}`, `Convert ${name} source’s unit`, {
              conversion: { kind: 'convert_unit', table: side, valueColumn: column },
            });
          } else if (field === 'denominator' && !sameDenominator) {
            options.push({ id: `rebase-${side}`, label: `Rebase ${name} source’s rate`, rebase: side });
          }
        }
      }
      break;
    }
  }
  if (field && field !== 'geographyLevel') {
    offer(`keep-${field}`, retained[field], { keepSeparate: { [field]: true } });
  }
  const match = matchFor(flag, report);
  if (match) {
    const pair = [{ left: match.left.name, right: match.right.name }];
    offer('approve', 'Confirm these are the same place', flag.code === 'spacing_review' ?
      { approveSpacing: pair } : { approveTransliteration: pair });
  }
  if (flag.code === 'unmatched_keys' && report.candidateRowCount) {
    offer('drop', 'Exclude unmatched rows', { unmatched: 'drop' });
  }
  return options;
}

function reviewRow(flag: Conflict, report: AuditReport): ReviewRow {
  const match = matchFor(flag, report);
  const field = fields[flag.code as keyof typeof fields];
  const sides = (side: Side): string => {
    if (match) return match[side].name;
    if (field) {
      const values = report.tables[side][field];
      if (field === 'unit') return list(values.map(formatUnit));
      if (field === 'ageBand') return list(values.map(formatAge));
      if (field === 'denominator') return list(values.map((value) => value[0].toUpperCase() + value.slice(1)));
      return list(values);
    }
    const count = flag.rows[side].length;
    const columns = flag.columns[side].join(', ');
    return [columns, count ? `${count} ${count === 1 ? 'row' : 'rows'}` : ''].filter(Boolean).join(' · ') || '—';
  };

  const key = match ? JSON.stringify([flag.code, match.left.name, match.right.name]) :
    field || flag.code === 'unmatched_keys' || flag.code === 'no_matching_rows' ?
      field ?? flag.code : JSON.stringify([flag.code, flag.explanation]);
  return {
    key, label: labels[flag.code], values: { left: sides('left'), right: sides('right') },
    note: flag.code === 'denominator_mismatch' ? 'These rates divide by different populations.' :
      (field || match) ? '' : flag.explanation,
    flag, options: optionsFor(flag, report),
  };
}

export function rowsFor(result: SafeJoinResult): ReviewRow[] {
  // Show missing pairs caused by disjoint years or age bands through their originating conflicts.
  // The core still checks missing pairs after each decision.
  const { report, openFlags } = result;
  const noSharedScope = openFlags.some(({ code }) =>
    (code === 'year_mismatch' && !shared(report, 'year').length) ||
    ((code === 'non_nested_age_bins' || code === 'age_band_mismatch') && !shared(report, 'ageBand').length));
  const explained = noSharedScope && !report.unmatchedNames.left.length && !report.unmatchedNames.right.length;
  return report.flags
    .filter(({ code }) => !explained || (code !== 'unmatched_keys' && code !== 'no_matching_rows'))
    .map((flag) => reviewRow(flag, report));
}

export function combine(decisions: Map<string, Decision>): Choices {
  const choices: Choices = {};
  for (const { choice } of decisions.values()) {
    if (choice.keepSeparate) choices.keepSeparate = { ...choices.keepSeparate, ...choice.keepSeparate };
    if (choice.restrictYear) choices.restrictYear = choice.restrictYear;
    if (choice.restrictAgeBand) choices.restrictAgeBand = choice.restrictAgeBand;
    if (choice.approveSpacing) choices.approveSpacing = [...choices.approveSpacing ?? [], ...choice.approveSpacing];
    if (choice.approveTransliteration) {
      choices.approveTransliteration = [...choices.approveTransliteration ?? [], ...choice.approveTransliteration];
    }
    if (choice.unmatched) choices.unmatched = choice.unmatched;
    if (choice.conversion) choices.conversion = choice.conversion;
  }
  return choices;
}

export function description(report: AuditReport, side: Side): string {
  const table = report.tables[side];
  const unit = table.unit[0] === 'percent' && table.unit.length === 1 ? '%' : list(table.unit.map(formatUnit));
  const denominator = table.denominator.length ? ` ${unit === '%' ? 'of ' : ''}${list(table.denominator)}` : '';
  const age = table.ageBand.length && !table.denominator.some((value) => value.includes('aged')) ?
    ` · ${table.ageBand[0] === 'all ages' && table.ageBand.length === 1 ? 'All ages' :
      `${table.ageBand.length === 1 ? 'Age' : 'Ages'} ${list(table.ageBand.map(formatAge))}`}` : '';
  return `${unit}${denominator}${age}`;
}
