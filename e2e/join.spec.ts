import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import duckdb from '@duckdb/node-api';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { parse } from 'csv-parse/sync';

const exampleChoices = [
  ['Unit decision', 'Keep source units'],
  ['Denominator decision', 'Keep source measures separate'],
  ['Year decision', 'Keep source years'],
  ['Age band decision', 'Keep source age bands'],
  ['Place name decision for Westport and West Port', 'Confirm these are the same place'],
] as const;

async function record(page: Page, label: string, value: string) {
  const select = page.getByLabel(label);
  await select.selectOption({ label: value });
  await select.locator('xpath=ancestor::tr').getByRole('button', { name: 'Record choice' }).click();
}

async function pickFiles(page: Page, left: string, right: string) {
  await page.getByRole('button', { name: 'Replace CSVs' }).click();
  await page.getByLabel('First CSV').setInputFiles(left);
  await page.getByLabel('Second CSV').setInputFiles(right);
  await page.getByRole('button', { name: 'Audit CSVs' }).click();
}

async function expectUnselected(page: Page, count: number) {
  const controls = page.getByRole('combobox');
  await expect(controls).toHaveCount(count);
  for (const control of await controls.all()) {
    await expect(control).toHaveValue('');
    await expect(control.locator('option:checked')).toHaveText('Select a choice');
  }
}

async function expectNoPageOverflow(page: Page) {
  expect(await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  })).toBe(0);
}

test('reviews five example conflicts and replays all three browser downloads', async ({ page, baseURL }, testInfo) => {
  const directory = testInfo.outputPath();
  const projectURL = new URL('./', baseURL).href;
  const outsideProject: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(projectURL)) outsideProject.push(request.url());
  });
  const [scriptResponse, stylesheetResponse, documentResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().resourceType() === 'script'),
    page.waitForResponse((response) => response.request().resourceType() === 'stylesheet'),
    page.goto('./'),
  ]);
  await expect(page).toHaveURL(projectURL);
  expect(documentResponse?.ok()).toBe(true);
  for (const response of [scriptResponse, stylesheetResponse]) {
    expect(response.ok()).toBe(true);
    expect(response.url()).toMatch(/\/apples-to-oranges\/assets\//);
  }
  await expect(page).toHaveTitle('Apples to Oranges');
  await expect(page.getByRole('heading', { level: 1, name: 'Apples to Oranges' })).toBeInViewport();
  await expect(page.getByRole('heading', { name: '5 conflicts — join blocked' })).toBeVisible();
  const gate = page.getByRole('button', { name: 'Join', exact: true });
  const csv = page.getByRole('button', { name: 'Joined CSV' });
  const sql = page.getByRole('button', { name: 'DuckDB SQL', exact: true });
  const python = page.getByRole('button', { name: 'Python script' });
  await expect(gate).toBeDisabled();
  await expect(csv).toBeDisabled();
  await expect(sql).toBeDisabled();
  await expect(python).toBeDisabled();
  await expectUnselected(page, 5);
  await page.screenshot({ path: 'screenshots/01-blocked.png' });

  await page.getByLabel('Unit decision', { exact: true }).selectOption({ label: 'Keep source units' });
  await expect(gate).toBeDisabled();
  await expect(page.getByText(/1 of 5 recorded/)).toHaveCount(0);
  await page.getByRole('row', { name: /^Unit/ }).getByRole('button').press('Enter');
  await record(page, ...exampleChoices[1]);
  await record(page, ...exampleChoices[2]);
  await expect(page.getByRole('status')).toContainText('3 of 5 recorded');
  await expect(page.getByRole('code')).toContainText('Recorded: Keep source years');
  await page.screenshot({ path: 'screenshots/02-partial.png' });

  await record(page, ...exampleChoices[3]);
  await expect(gate).toBeDisabled();
  await record(page, ...exampleChoices[4]);
  await expect(gate).toBeEnabled();
  await expect(csv).toBeDisabled();
  await expect(page.getByRole('code')).toContainText('WITH "verified" AS MATERIALIZED');
  await page.screenshot({ path: 'screenshots/03-ready.png' });

  await page.getByLabel('Year decision').selectOption('');
  await page.getByRole('button', { name: 'Clear choice' }).click();
  await expect(gate).toBeDisabled();
  await record(page, ...exampleChoices[2]);
  await gate.click();
  await expect(page.getByRole('heading', { name: '6 rows joined' })).toBeVisible();
  await page.screenshot({ path: 'screenshots/04-joined.png' });

  async function save(button: ReturnType<Page['getByRole']>, filename: string) {
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    expect(download.suggestedFilename()).toBe(filename);
    await download.saveAs(join(directory, filename));
  }
  await save(csv, 'joined.csv');
  await save(sql, 'join.duckdb.sql');
  await save(python, 'join.py');
  await save(page.getByRole('button', { name: 'survey.csv' }), 'survey.csv');
  await save(page.getByRole('button', { name: 'census.csv' }), 'census.csv');
  const expected = parse(await readFile(join(directory, 'joined.csv'), 'utf8'));
  expect(expected).toHaveLength(7);
  expect(expected.at(-1)).toEqual(['Westport', '2025', '15–19', 'per 1,000', 'women aged 15–19', '15.3',
    'West Port', '2021', '25–34', 'percent', 'total population', '0.77', 'district', 'district']);
  const script = await readFile(join(directory, 'join.duckdb.sql'), 'utf8');
  expect(await page.getByRole('code').textContent()).toBe(script);
  const engine = await duckdb.DuckDBInstance.create(':memory:');
  const connection = await engine.connect();
  const previousDirectory = process.cwd();
  try {
    process.chdir(directory);
    const replay = await connection.runAndReadAll(script);
    expect([replay.columnNames(), ...replay.getRows()]).toEqual(expected);
  } finally {
    process.chdir(previousDirectory);
    connection.closeSync();
    engine.closeSync();
  }
  expect(parse(execFileSync('python3', ['join.py'], { cwd: directory, encoding: 'utf8' }))).toEqual(expected);
  expect(outsideProject).toEqual([]);
});

test('updates the conflict headline as choices are recorded or cleared', async ({ page }) => {
  await page.goto('./');
  const heading = (name: string) => page.getByRole('heading', { name, exact: true });
  const liveStatus = page.getByRole('status');
  const initial = heading('5 conflicts — join blocked');
  await expect(initial.locator('[aria-hidden="true"]')).toHaveText('!');
  await expectUnselected(page, 5);

  const [unit, keepUnits] = exampleChoices[0];
  await page.getByLabel(unit, { exact: true }).selectOption({ label: keepUnits });
  await expect(initial).toBeVisible();
  await expect(liveStatus).toContainText('5 conflicts — join blocked');
  await record(page, ...exampleChoices[0]);
  await expect(heading('4 conflicts left — join blocked')).toBeVisible();
  for (const [label] of exampleChoices.slice(1)) await expect(page.getByLabel(label)).toHaveValue('');

  for (const [label, value] of exampleChoices.slice(1, 3)) await record(page, label, value);
  await expect(heading('2 conflicts left — join blocked')).toBeVisible();
  await expect(liveStatus).toContainText('2 conflicts left — join blocked');
  await record(page, ...exampleChoices[3]);
  await expect(heading('1 conflict left — join blocked')).toBeVisible();
  await record(page, ...exampleChoices[4]);
  await expect(heading('Ready to join')).toBeVisible();
  await expect(heading('Ready to join').locator('[aria-hidden="true"]')).toHaveText('✓');
  await expect(liveStatus).toContainText('Ready to join');

  await page.getByLabel(unit, { exact: true }).selectOption('');
  await expect(heading('Ready to join')).toBeVisible();
  await page.getByRole('button', { name: 'Clear choice' }).click();
  await expect(heading('1 conflict left — join blocked')).toBeVisible();
  await expect(page.getByLabel(unit, { exact: true }).locator('option:checked')).toHaveText('Select a choice');
  await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeDisabled();
});

test('wraps, scrolls and copies the complete DuckDB SQL preview', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./');
  const preview = page.getByRole('region', { name: 'DuckDB SQL preview' });
  const code = preview.getByRole('code');
  const lastCharacterIsVisible = () => code.evaluate((element) => {
    const text = element.firstChild!;
    const end = text.textContent!.trimEnd().length;
    const range = document.createRange();
    range.setStart(text, end - 1);
    range.setEnd(text, end);
    const last = range.getBoundingClientRect();
    const scrollport = element.parentElement!.getBoundingClientRect();
    return last.height > 0 && last.top >= scrollport.top && last.bottom <= scrollport.bottom + 1 &&
      last.left >= scrollport.left && last.right <= scrollport.right;
  });
  const assertCopy = async () => {
    await page.getByRole('button', { name: 'Copy SQL', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await code.textContent());
  };
  for (const [label, value] of exampleChoices.slice(0, 3)) await record(page, label, value);
  await expect(code).toContainText('Recorded: Keep source years');
  expect(await lastCharacterIsVisible()).toBe(true);
  await assertCopy();

  for (const [label, value] of exampleChoices.slice(3)) await record(page, label, value);
  await expect(code).toContainText('WITH "verified" AS MATERIALIZED');
  const dimensions = () => preview.evaluate((element) => ({
    width: element.clientWidth, height: element.clientHeight,
    scrollWidth: element.scrollWidth, scrollHeight: element.scrollHeight, scrollTop: element.scrollTop,
  }));
  const atTop = await dimensions();
  expect(atTop.scrollWidth).toBe(atTop.width);
  expect(atTop.scrollHeight).toBeGreaterThan(atTop.height);
  expect(atTop.scrollTop).toBe(0);
  await preview.press('End');
  await expect.poll(async () => {
    const { scrollTop, height, scrollHeight } = await dimensions();
    return Math.abs(scrollTop + height - scrollHeight);
  }).toBeLessThanOrEqual(1);
  expect(await lastCharacterIsVisible()).toBe(true);
  await assertCopy();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: 'screenshots/05-sql-scrolled.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await dimensions();
  expect(narrow.scrollWidth).toBe(narrow.width);
  await expectNoPageOverflow(page);
});

test('fits four full-size Export actions in a spaced grid at 1600 by 1000', async ({ page }) => {
  await page.goto('./');
  const panel = page.getByRole('region', { name: 'Export', exact: true });
  const buttons = panel.locator('.export-controls').getByRole('button');
  const verifyGrid = async () => {
    await expect(buttons).toHaveText(['Join', 'Joined CSV', 'DuckDB SQL', 'Python script']);
    const boxes = await Promise.all((await buttons.all()).map(async (button) => (await button.boundingBox())!));
    for (const box of boxes) {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(16);
      expect(box.x + box.width).toBeLessThanOrEqual(1584);
      expect(box.y + box.height).toBeLessThanOrEqual(968);
    }
    const [join, csv, sql, python] = boxes;
    expect(join.y).toBe(csv.y);
    expect(sql.y).toBe(python.y);
    expect(join.x).toBe(sql.x);
    expect(csv.x).toBe(python.x);
    expect(csv.x - (join.x + join.width)).toBeGreaterThanOrEqual(12);
    expect(sql.y - (join.y + join.height)).toBeGreaterThanOrEqual(12);
    const panelBox = (await panel.boundingBox())!;
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(980);
  };
  await verifyGrid();
  for (const [label, value] of exampleChoices) await record(page, label, value);
  await verifyGrid();
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await verifyGrid();
});

test('audits replacement files and applies a supported shared-year restriction', async ({ page }) => {
  await page.goto('./');
  await pickFiles(page, 'examples/year-mismatch-left.csv', 'examples/year-mismatch-right.csv');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('heading', { name: '2 conflicts — join blocked' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'year-mismatch-left.csv' })).toBeVisible();
  await expectUnselected(page, 2);
  await record(page, 'Year decision', 'Use shared year 2021');
  await expect(page.getByRole('heading', { name: 'Ready to join' })).toBeVisible();
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(page.getByRole('heading', { name: '1 row joined' })).toBeVisible();
  await page.getByRole('button', { name: 'Replace CSVs' }).click();
  await page.getByRole('button', { name: 'Load example CSVs' }).click();
  await expect(page.getByRole('heading', { name: '5 conflicts — join blocked' })).toBeVisible();
  await expectUnselected(page, 5);
  await expect(page.getByRole('button', { name: 'Joined CSV' })).toBeDisabled();
});

test('shows structural blockers and retains the report on an invalid upload', async ({ page }) => {
  await page.goto('./');
  await pickFiles(page, 'examples/duplicate-keys-left.csv', 'examples/duplicate-keys-right.csv');
  await expect(page.getByRole('rowheader', { name: 'Duplicate keys' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Replace CSVs' }).click();
  await page.getByLabel('First CSV').setInputFiles({ name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n"bad') });
  await page.getByLabel('Second CSV').setInputFiles('examples/survey.csv');
  await page.getByRole('button', { name: 'Audit CSVs' }).click();
  await expect(page.getByRole('alert')).toContainText('Cannot read CSV records');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('rowheader', { name: 'Duplicate keys' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Replace CSVs' })).toBeFocused();
});

test('reviews rate rebasing with two verified populations', async ({ page }) => {
  await page.goto('./');
  await pickFiles(page, 'examples/denominator-mismatch-left.csv', 'examples/denominator-mismatch-right.csv');
  const denominator = page.getByLabel('Denominator decision');
  await denominator.selectOption({ label: 'Rebase first source’s rate' });
  await page.getByLabel('Source population column').selectOption({ label: 'births' });
  await page.getByLabel('Target population column').selectOption({ label: 'total_population' });
  await page.getByLabel('Rationale').fill('Both populations describe the same place, year and age band.');
  await page.getByLabel('I verified that the numerator applies to the target population.').check();
  await denominator.locator('xpath=ancestor::tr').getByRole('button', { name: 'Record choice' }).click();
  await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeEnabled();
  await expect(page.getByRole('code')).toContainText('as percent of total population');
});

test('has visible keyboard focus and passes the automated WCAG AA checks', async ({ page }) => {
  await page.goto('./');
  await page.keyboard.press('Tab');
  const replace = page.getByRole('button', { name: 'Replace CSVs' });
  await expect(replace).toBeFocused();
  await expect(replace).toHaveCSS('outline-style', 'solid');
  const scan = () => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect((await scan()).violations.map(({ id }) => id)).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByLabel('First CSV')).toBeFocused();
  expect((await scan()).violations.map(({ id }) => id)).toEqual([]);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoPageOverflow(page);
  await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeDisabled();
});
