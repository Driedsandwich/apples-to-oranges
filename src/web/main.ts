import { NAME, TAGLINE } from '../config.js';
import { safeJoin } from '../join.js';
import type { Choices, CsvTable, SafeJoinResult } from '../join.js';
import { parseTable } from '../input.js';
import { combine, description, names, rowsFor } from './review.js';
import type { Decision, ReviewRow } from './review.js';
import survey from '../../examples/survey.csv?raw';
import census from '../../examples/census.csv?raw';
import './tokens.css';
import './styles.css';

type Source = CsvTable & { title: string };
type Sources = [Source, Source];
const examples: Sources = [
  { path: './survey.csv', title: 'District survey 2025', csv: survey },
  { path: './census.csv', title: 'Census 2021', csv: census },
];
const sides = ['left', 'right'] as const;
const app = document.querySelector<HTMLDivElement>('#app')!;
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]!);

app.innerHTML = `
  <header class="masthead">
    <h1>${escape(NAME)}</h1>
    <button id="replace" class="secondary" type="button">Replace CSVs</button>
  </header>
  <main id="report"></main>
  <p id="announcement" class="visually-hidden" role="status"></p>
  <dialog id="files" aria-labelledby="file-heading">
    <form id="upload">
      <h2 id="file-heading">Replace CSVs</h2>
      <p>Choose two UTF-8 CSV files. The files stay in this browser.</p>
      <label for="first-file">First CSV</label>
      <input type="file" id="first-file" name="first" accept=".csv,text/csv" required>
      <label for="second-file">Second CSV</label>
      <input type="file" id="second-file" name="second" accept=".csv,text/csv" required>
      <p id="upload-error" class="form-error" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="submit" class="primary">Audit CSVs</button>
        <button type="button" id="examples" class="secondary">Load example CSVs</button>
        <button type="button" id="cancel" class="secondary">Cancel</button>
      </div>
    </form>
  </dialog>
`;

const report = document.querySelector<HTMLElement>('#report')!;
const dialog = document.querySelector<HTMLDialogElement>('#files')!;
const upload = document.querySelector<HTMLFormElement>('#upload')!;
const announcement = document.querySelector<HTMLElement>('#announcement')!;
const uploadError = document.querySelector<HTMLElement>('#upload-error')!;
let sources = examples;
let result: SafeJoinResult;
let joined = false;
let uploadVersion = 0;
const decisions = new Map<string, Decision>();
const drafts = new Map<string, string>();
const seen = new Map<string, ReviewRow>();
let visible: ReviewRow[] = [];

function updateRows(): void {
  for (const row of rowsFor(result)) {
    row.options = row.options.filter((option) => !option.rebase || populationColumns(option.rebase).length >= 2);
    seen.set(row.key, row);
  }
  visible = [...seen.values()];
}

function inspect(): void {
  result = safeJoin(sources[0], sources[1], combine(decisions));
  updateRows();
}

function load(next: Sources): void {
  const nextResult = safeJoin(next[0], next[1]);
  sources = next;
  result = nextResult;
  joined = false;
  decisions.clear();
  drafts.clear();
  seen.clear();
  updateRows();
  render();
}

function sourceSummary(side: typeof sides[number]): string {
  const { title } = sources[side === 'left' ? 0 : 1];
  const places = names(result.report, side);
  return `<section class="source">
    <h3>${escape(title)}</h3>
    <p>${escape(description(result.report, side))}</p>
    ${places.length ? `<ul aria-label="Places">${places.slice(0, 6).map((name) => `<li>${escape(name)}</li>`).join('')}
    ${places.length > 6 ? `<li>+${places.length - 6} more</li>` : ''}</ul>` :
    `<p>${result.report.tables[side].rowCount} data rows</p>`}
  </section>`;
}

function conflictRow(row: ReviewRow, index: number): string {
  const recorded = decisions.get(row.key);
  const selected = drafts.get(row.key) ?? recorded?.option.id ?? '';
  const open = result.openFlags.includes(row.flag);
  const options = row.options.some(({ id }) => id === recorded?.option.id) || !recorded ?
    row.options : [...row.options, recorded.option];
  return `<tr>
    <th scope="row" id="label-${index}">${row.label}</th>
    <td>${escape(row.values.left)}</td><td>${escape(row.values.right)}</td>
    <td colspan="2" class="decision-cell">
      ${options.length ? `<div class="decision">
        ${row.note ? `<p id="note-${index}">${escape(row.note)}</p>` : ''}
        <div class="choice-field">
          <label class="visually-hidden" for="choice-${index}">${row.label} decision${row.label === 'Place name' ?
            ` for ${escape(row.values.left)} and ${escape(row.values.right)}` : ''}</label>
          <select id="choice-${index}" data-index="${index}" ${row.note ? `aria-describedby="note-${index}"` : ''}>
            <option value="" ${selected === '' ? 'selected' : ''}>Select a choice</option>
            ${options.map((option) => `<option value="${option.id}" ${selected === option.id ? 'selected' : ''}>${escape(option.label)}</option>`).join('')}
          </select>
        </div>
        <button class="${recorded && selected === recorded.option.id ? 'secondary' : 'primary'}" type="button"
          id="record-${index}" data-record="${index}" aria-describedby="label-${index}">${recorded && selected === recorded.option.id ?
            '✓ Recorded' : 'Record choice'}</button>
      </div>
      <div id="details-${index}" class="details" hidden></div>
      <p id="row-error-${index}" class="form-error" role="alert" hidden></p>` :
      `<p>${escape(row.note)} ${escape(row.flag.decision)}</p>`}
      ${!open && !recorded ? '<p class="resolution">Resolved by the current scope or another choice.</p>' : ''}
    </td>
  </tr>`;
}

function previewText(): string {
  if (result.status === 'joined') return result.artifacts.sql;
  const comments = [...decisions.values()].map(({ option }) => `-- Recorded: ${option.label}`);
  return [
    "WITH survey AS (FROM read_csv('survey.csv')),",
    "     census AS (FROM read_csv('census.csv'))",
    `-- Join clause pending recorded choices${decisions.size ? ` (${decisions.size} recorded)` : ''}`,
    ...comments,
  ].join('\n');
}

function render(): void {
  const rowCount = result.status === 'joined' ? result.joinedRowCount : 0;
  const rowLabel = `${rowCount} ${rowCount === 1 ? 'row' : 'rows'}`;
  const ready = result.status === 'joined';
  const count = visible.length;
  const recorded = decisions.size;
  const unresolved = visible.filter((row) => result.openFlags.includes(row.flag));
  const remaining = unresolved.filter((row) => !decisions.has(row.key));
  const fixData = remaining.some((row) => !row.options.length);
  const issues = result.status === 'blocked' ? result.choiceErrors : [];
  const blockers = unresolved.length;
  const blockedStatus = blockers ?
    `${blockers} ${blockers === 1 ? 'conflict' : 'conflicts'}${recorded ? ' left' : ''} — join blocked` :
    'Join blocked — review choices';
  const joinStatus = joined ? `${rowLabel} joined` : ready ? 'Ready to join' : blockedStatus;
  const summary = ready ? (joined ? 'CSV, SQL and Python are ready to download.' : 'All blocking conflicts are resolved.') :
    recorded ? `${recorded} of ${count} recorded. ${fixData ? 'Review the remaining blockers.' : 'Join stays locked until all blockers are resolved.'}` :
    fixData ? 'Review the conflicts below to see what each source needs.' :
    'Record a choice for each conflict to enable Join.';
  const gateText = joined ? `${rowLabel} joined` :
    ready ? `${rowLabel} ready` : issues.length ? 'Review choice errors' :
    fixData ? 'Resolve remaining blockers' : remaining.length ?
      `Record ${remaining.length} ${remaining.length === 1 ? 'choice' : 'choices'} first` : 'Resolve remaining conflicts';

  announcement.textContent = `${joinStatus}. ${summary}`;
  report.innerHTML = `
    <section class="summary" aria-label="Join status and source tables">
      <div class="status ${ready ? 'ready' : 'blocked'}">
        <h2><span class="status-icon" aria-hidden="true">${ready ? '✓' : '!'}</span><span>${joinStatus}</span></h2>
        <p>${summary}</p>
      </div>
      ${sides.map(sourceSummary).join('')}
    </section>
    <section aria-labelledby="conflict-heading" class="conflicts">
      <h2 id="conflict-heading" class="section-heading">Conflicts</h2>
      ${count ? `<div class="table-frame" role="region" aria-label="Conflict table" tabindex="0">
        <table aria-labelledby="conflict-heading">
          <colgroup><col class="col-conflict"><col class="col-first"><col class="col-second"><col><col></colgroup>
          <thead><tr><th scope="col">Conflict</th><th scope="col">${escape(sources[0].title)}</th>
            <th scope="col">${escape(sources[1].title)}</th><th scope="col" colspan="2">Decision</th></tr></thead>
          <tbody>${visible.map(conflictRow).join('')}</tbody>
        </table></div>` : '<p class="empty">The core found no conflicts in these files.</p>'}
      ${issues.length ? `<ul class="issues" aria-label="Choice errors">${issues.map((issue) => `<li>${escape(issue)}</li>`).join('')}</ul>` : ''}
    </section>
    <section class="export" aria-labelledby="export-heading">
      <div class="export-header">
        <h2 id="export-heading" class="section-heading">Export</h2>
        ${joined ? `<p class="replay-note">Run the SQL or Python in a directory containing the same two source files as
        <button class="link" type="button" data-source="0">survey.csv</button> and
        <button class="link" type="button" data-source="1">census.csv</button>.</p>` : ''}
      </div>
      <div class="export-grid">
        <div class="export-controls">
          <div class="export-action">
            <button id="join" class="primary" ${ready && !joined ? '' : 'disabled'} aria-describedby="join-status"
              type="button">${ready ? '' : '<span class="lock" aria-hidden="true"></span>'}Join</button>
            <span id="join-status">${gateText}</span>
          </div>
          ${[['csv', 'Joined CSV'], ['sql', 'DuckDB SQL'], ['python', 'Python script']].map(([type, label]) =>
            `<div class="export-action">
              <button class="secondary" data-download="${type}" aria-describedby="${type}-status"
                type="button" ${joined ? '' : 'disabled'}>${label}</button>
              <span id="${type}-status">${joined ? 'Ready to download' : 'Available after Join'}</span>
            </div>`).join('')}
        </div>
        <div class="sql-panel">
          <div class="sql-header">
            <h3 id="sql-heading">DuckDB SQL preview</h3>
            <button class="secondary" id="copy-sql" type="button">Copy SQL</button>
          </div>
          <div class="sql-body">
            <pre role="region" tabindex="0" aria-labelledby="sql-heading"><code>${escape(previewText())}</code></pre>
          </div>
        </div>
      </div>
    </section>
  `;
}

async function copySql(button: HTMLButtonElement): Promise<void> {
  const code = report.querySelector<HTMLElement>('.sql-panel code')!;
  try {
    await navigator.clipboard.writeText(code.textContent!);
    if (!button.isConnected) return;
    button.textContent = 'Copied';
    announcement.textContent = 'SQL preview copied.';
  } catch {
    if (!button.isConnected) return;
    code.parentElement?.focus({ preventScroll: true });
    window.getSelection()?.selectAllChildren(code);
    button.textContent = 'Press Ctrl+C or ⌘C';
    announcement.textContent = 'SQL preview selected. Press Control+C or Command+C to copy.';
  }
}

function download(filename: string, data: string, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function populationColumns(side: 'left' | 'right'): string[] {
  const table = sources[side === 'left' ? 0 : 1];
  const reserved = result.report.keyColumns.map((column) => column[side]);
  reserved.push(result.report.tables[side].valueColumn);
  return parseTable(table).headers.filter((name) => !reserved.includes(name) &&
    !/^(unit|units|measurement unit|denominator|base population|population base|geography|geography level|geo level)$/i
      .test(name.replace(/[_-]/g, ' ')));
}

function displayDraft(index: number, selected: string): void {
  const row = visible[index];
  const button = document.querySelector<HTMLButtonElement>(`#record-${index}`)!;
  const previous = decisions.get(row.key);
  const recorded = previous && previous.option.id === selected && !previous.option.rebase;
  button.textContent = recorded ? '✓ Recorded' : previous && !selected ? 'Clear choice' : 'Record choice';
  button.className = recorded ? 'secondary' : 'primary';
  const field = document.querySelector<HTMLElement>(`#details-${index}`)!;
  const option = row.options.find(({ id }) => id === selected);
  field.hidden = !option?.rebase;
  field.innerHTML = '';
  if (!option?.rebase) return;

  const columns = populationColumns(option.rebase);
  const rebase = previous?.choice.conversion?.kind === 'rebase_rate' && previous.choice.conversion.table === option.rebase ?
    previous.choice.conversion : undefined;
  const items = (current?: string) => '<option value="">Select a column</option>' +
    columns.map((name) => `<option ${name === current ? 'selected' : ''}>${escape(name)}</option>`).join('');
  const target = result.report.tables[option.rebase === 'left' ? 'right' : 'left'].denominator[0];
  field.innerHTML = `
    <p>Choose verified population counts to rebase to ${escape(target)}.</p>
    <label>Source population column<select data-field="source">${items(rebase?.sourcePopulationColumn)}</select></label>
    <label>Target population column<select data-field="target">${items(rebase?.targetPopulationColumn)}</select></label>
    <label>Rationale <input type="text" data-field="rationale" value="${escape(rebase?.rationale ?? '')}"></label>
    <label class="attestation"><input type="checkbox" data-field="attest" ${rebase ? 'checked' : ''}>
      I verified that the numerator applies to the target population.</label>
  `;
}

function record(index: number): void {
  const row = visible[index];
  const select = document.querySelector<HTMLSelectElement>(`#choice-${index}`)!;
  const error = document.querySelector<HTMLElement>(`#row-error-${index}`)!;
  const showError = (message: string) => {
    error.hidden = false;
    error.textContent = message;
  };
  const previous = decisions.get(row.key);
  const option = row.options.find(({ id }) => id === select.value) ??
    (select.value && select.value === previous?.option.id ? previous.option : undefined);
  if (!option) {
    if (!previous) {
      showError('Select a choice before recording.');
      select.focus();
      return;
    }
    decisions.delete(row.key);
    drafts.delete(row.key);
  } else {
    let choice: Choices = option.choice ?? {};
    if (option.rebase) {
      const field = document.querySelector<HTMLElement>(`#details-${index}`)!;
      if (field.hidden) {
        displayDraft(index, option.id);
        field.querySelector('select')?.focus();
        return;
      }
      const sourcePopulationColumn = field.querySelector<HTMLSelectElement>('[data-field="source"]')!.value;
      const targetPopulationColumn = field.querySelector<HTMLSelectElement>('[data-field="target"]')!.value;
      const rationale = field.querySelector<HTMLInputElement>('[data-field="rationale"]')!.value.trim();
      const verified = field.querySelector<HTMLInputElement>('[data-field="attest"]')!.checked;
      if (!sourcePopulationColumn || !targetPopulationColumn || sourcePopulationColumn === targetPopulationColumn || !rationale || !verified) {
        showError('Choose two distinct population columns, give a rationale and verify the numerator.');
        return;
      }
      const { valueColumn } = result.report.tables[option.rebase];
      const targetDenominator = result.report.tables[option.rebase === 'left' ? 'right' : 'left'].denominator[0];
      choice = { conversion: {
        kind: 'rebase_rate', table: option.rebase, valueColumn: valueColumn!,
        sourcePopulationColumn, targetPopulationColumn, targetDenominator,
        numeratorAppliesToTarget: true, rationale,
      }};
    }
    decisions.set(row.key, { option, choice });
  }
  joined = false;
  inspect();
  render();
  document.querySelector<HTMLButtonElement>(`#record-${index}`)?.focus();
}

report.addEventListener('change', (event) => {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement) || select.dataset.index === undefined) return;
  const index = Number(select.dataset.index);
  drafts.set(visible[index].key, select.value);
  displayDraft(index, select.value);
  document.querySelector<HTMLElement>(`#row-error-${index}`)!.hidden = true;
});

report.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.record !== undefined) {
    record(Number(button.dataset.record));
  } else if (button.id === 'copy-sql') {
    void copySql(button);
  } else if (button.id === 'join' && result.status === 'joined') {
    joined = true;
    render();
    report.querySelector<HTMLButtonElement>('[data-download="csv"]')?.focus();
  } else if (joined && result.status === 'joined') {
    switch (button.dataset.download) {
      case 'csv': download('joined.csv', result.artifacts.csv, 'text/csv;charset=utf-8'); break;
      case 'sql': download('join.duckdb.sql', result.artifacts.sql, 'text/plain;charset=utf-8'); break;
      case 'python': download('join.py', result.artifacts.python, 'text/plain;charset=utf-8'); break;
    }
    if (button.dataset.source !== undefined) {
      const source = sources[Number(button.dataset.source)];
      download(source.path.slice(2), source.csv, 'text/csv;charset=utf-8');
    }
  }
});

document.querySelector('#replace')!.addEventListener('click', () => {
  upload.reset();
  uploadError.hidden = true;
  uploadVersion++;
  upload.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = false;
  dialog.showModal();
});
document.querySelector('#cancel')!.addEventListener('click', () => dialog.close());
document.querySelector('#examples')!.addEventListener('click', () => {
  load(examples);
  dialog.close();
});
upload.addEventListener('submit', async (event) => {
  event.preventDefault();
  uploadError.hidden = true;
  const [first, second] = [...upload.querySelectorAll<HTMLInputElement>('input[type="file"]')].map((input) => input.files?.[0]);
  if (!first || !second) return;
  const submit = upload.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const version = ++uploadVersion;
  submit.disabled = true;
  try {
    const decode = async (file: File) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
    const [left, right] = await Promise.all([decode(first), decode(second)]);
    if (!dialog.open || version !== uploadVersion) return;
    load([
      { title: first.name, path: './survey.csv', csv: left },
      { title: second.name, path: './census.csv', csv: right },
    ]);
    dialog.close();
  } catch (error) {
    if (!dialog.open || version !== uploadVersion) return;
    uploadError.textContent = error instanceof TypeError ? 'Use UTF-8 encoded CSV files.' : (error as Error).message;
    uploadError.hidden = false;
  } finally {
    if (version === uploadVersion) submit.disabled = false;
  }
});

load(examples);
