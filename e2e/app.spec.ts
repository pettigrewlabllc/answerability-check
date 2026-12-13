import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

const MESSY = join(import.meta.dirname, '..', 'tests', 'messy');
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/screens/${name}-${test.info().project.name}.png` });

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}

test('opening screen shows a worked result before asking for anything', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await expect(page.getByText('Not with these tables').first()).toBeVisible();
  await expect(page.getByRole('link', { name: /Open this example/ })).toBeVisible();
  await expect(page.getByText('Free, no sign-up', { exact: false })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await shot(page, 'landing');
  expect(errors).toEqual([]);
});

test('the example link lands on the Connecticut verdict and its evidence', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/?sample=counties&q=2');
  const tab = page.getByRole('tab', { selected: true });
  await expect(tab).toContainText('Not with these tables');
  await expect(page.locator('#step-4')).toBeInViewport({ ratio: 0.01 });
  await page.locator('ol button', { hasText: '0%' }).first().click();
  const ev = page.getByRole('region', { name: 'Evidence' });
  await expect(ev).toContainText('with its filter: 0.0% of rows find a match');
  await expect(ev).toContainText('Capitol Planning Region');
  await shot(page, 'connecticut-evidence');
  expect(errors).toEqual([]);
});

test('every sample loads with verdicts', async ({ page }) => {
  const errors = watchErrors(page);
  const expected: Record<string, string[]> = {
    'US counties': ['Answerable', 'Not with these tables', 'Answerable', 'Partly', 'Not with these tables'],
    // q2 has two real routes (CAND_ID, and the principal campaign committee): 8,195 vs 7,540 rows
    'Campaign finance': ['Answerable', 'Partly', 'Partly', 'Not with these tables', 'Answerable'],
    'Device fleet (made-up': ['Not without matching records', 'Answerable', 'Answerable', 'Not with these tables', 'Partly'],
    'Device fleet, definitions': ['Not without matching records', 'Looks answerable, not verified', 'Looks answerable, not verified', 'Looks answerable, not verified', 'Partly'],
  };
  for (const [label, verdicts] of Object.entries(expected)) {
    await page.goto('/');
    await page.getByRole('button', { name: new RegExp(label.replace(/[()]/g, '\\$&')) }).click();
    await expect(page.getByRole('tab')).toHaveCount(5);
    const tabs = await page.getByRole('tab').allTextContents();
    expect(tabs.map((t) => t.split(' · ')[1]), label).toEqual(verdicts);
  }
  expect(errors).toEqual([]);
});

test('messy files: each one is read or skipped with a reason, none takes the rest down', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(
    ['latin1_people.csv', 'ragged.csv', 'empty.csv', 'bom_scores.csv', 'semicolon_visits.csv', 'header_only.csv', 'lines.ndjson', 'weights.parquet'].map((f) => join(MESSY, f)),
  );
  await page.getByRole('button', { name: 'Read these' }).click();
  await expect(page.getByText('empty.csv was skipped: the file is empty.')).toBeVisible();
  await expect(page.getByText('read as latin-1', { exact: false })).toBeVisible();
  await expect(page.getByText('unnamed column', { exact: false })).toBeVisible();
  for (const t of ['latin1_people', 'ragged', 'bom_scores', 'semicolon_visits', 'header_only', 'lines', 'weights']) {
    await expect(page.getByText(t, { exact: true }).first()).toBeVisible();
  }
  await shot(page, 'messy');
  expect(errors).toEqual([]);
});

test('a spreadsheet and a saved questions.yml pick up where you left off', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(['sales_report.xlsx', 'sales_questions.yml'].map((f) => join(MESSY, f)));
  await page.getByRole('button', { name: 'Read these' }).click();
  await expect(page.getByText('header is row 4', { exact: false })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('tab').first()).toContainText('Answerable');
  await page.getByRole('tab').nth(1).click();
  await expect(page.getByText('Nothing here comes close', { exact: false })).toBeVisible();
  await shot(page, 'excel-saved');
  expect(errors).toEqual([]);
});

test('a dbt semantic models file gets its declared joins checked against the data', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(['sales_report.xlsx', 'sales_semantic.yml'].map((f) => join(MESSY, f)));
  await page.getByRole('button', { name: 'Read these' }).click();
  await expect(page.getByText('Joins your semantic models declare', { exact: false })).toBeVisible();
  await expect(page.getByText('Holds.', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Duplicate keys.', { exact: false })).toBeVisible();
  await shot(page, 'semantic');
  expect(errors).toEqual([]);
});

test('the plain national question finds Connecticut on its own, and the draft names the words it left out', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.getByRole('button', { name: /US counties/ }).click();
  await expect(page.getByRole('tab')).toHaveCount(5);
  await page.getByRole('tab').first().click();
  await expect(page.getByText(/Every row that falls out is STNAME = Connecticut/)).toBeVisible();
  await expect(page.getByText(/3,617,176/)).toBeVisible();
  await shot(page, 'segment');
  await page.getByRole('textbox', { name: 'Question 5' }).fill('What is the population density of each Connecticut county?');
  await page.getByRole('button', { name: 'Draft the reading' }).click();
  await expect(page.getByText(/aren.t in the reading: density/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('when the draft is unsure it asks, with real values, and the answer fills the reading', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.getByRole('button', { name: /US counties/ }).click();
  await expect(page.getByRole('tab')).toHaveCount(5);
  await page.getByRole('textbox', { name: 'Question 5' }).fill('How many births were there in each state in 2023?');
  await page.getByRole('button', { name: 'Draft the reading' }).click();
  const ask = page.getByRole('group', { name: /What does .state. mean here\?/ });
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('Values like');
  await ask.getByText('state_population_2023.NAME').click();
  await expect(ask.getByRole('radio', { checked: true })).toHaveCount(1);
  await shot(page, 'ask');
  await page.getByRole('button', { name: 'Confirm this reading' }).last().click();
  await expect(page.getByRole('tab', { name: /Q5/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('your own question: draft, confirm, verdict', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.getByRole('button', { name: /Device fleet \(made-up/ }).click();
  await expect(page.getByRole('tab')).toHaveCount(5);
  const q5 = page.getByRole('textbox', { name: 'Question 5' });
  await q5.fill('How many active devices does each organization have?');
  await page.getByRole('button', { name: 'Draft the reading' }).click();
  const editor = page.getByText('How many active devices does each organization have?').locator('..');
  await expect(editor).toContainText('Drafted by matching words');
  await expect(editor.getByRole('textbox', { name: 'Concept' }).filter({ hasText: '' }).nth(1)).toHaveValue('active');
  await editor.getByRole('button', { name: 'Confirm this reading' }).click();
  await expect(page.getByRole('tab', { name: /Q5/ })).toContainText('Not without matching records');
  expect(errors).toEqual([]);
});

test('definitions only never says answerable', async ({ page }) => {
  await page.goto('/');
  await page.getByPlaceholder('Or paste CREATE TABLE statements').fill(
    'CREATE TABLE a (id int primary key, n int); CREATE TABLE b (id int primary key, a_id int references a(id), label text);',
  );
  await page.getByRole('button', { name: 'Read these' }).click();
  await page.getByRole('textbox', { name: 'Question 1' }).fill('How many b are there for each a?');
  await page.getByRole('button', { name: 'Draft the reading' }).click();
  await page.getByRole('button', { name: 'Confirm this reading' }).click();
  await expect(page.getByRole('tab').first()).not.toContainText(/· Answerable$/);
});

test('no serious or critical accessibility problems', async ({ page }) => {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  for (const url of ['/', '/?sample=counties&q=2']) {
    await page.goto(url);
    if (url !== '/') await expect(page.getByRole('tab')).toHaveCount(5);
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(bad.map((v) => `${v.id}: ${v.nodes.length} (${v.nodes[0]?.target})`), url).toEqual([]);
  }
});
