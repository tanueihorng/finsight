import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { seeded, unlock } from './helpers';
import { CUTOFF, EXECUTED_RECORD, WAIT, WAIT_RECORD, statement } from '../../test/fixtures/review-workflows.ts';

const verificationUrl = process.env.REVIEWFLOW_VERIFY_URL;
if (verificationUrl) test.use({ baseURL: verificationUrl });
const dataDir = () => process.env.REVIEWFLOW_VERIFY_DATA || process.env.FINSIGHT_E2E_DIR!;
const pageErrors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const errors: string[] = [];
  pageErrors.set(page, errors);
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(({ page }) => { expect(pageErrors.get(page)).toEqual([]); });

test('import dialog reconciles IBKR shares and native cash without writing the ledger', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await unlock(page);
  const accountResponse = await page.request.post('/api/accounts/add', { data: { name: 'Synthetic IBKR comparison' } });
  expect(accountResponse.ok()).toBeTruthy();
  const { newId: id } = await accountResponse.json();
  try {
    for (const [ccy, amount] of [['USD', 500], ['SGD', 100]]) {
      expect((await page.request.post(`/api/cash?account=${id}`, { data: { ccy, amount } })).ok()).toBeTruthy();
    }
    expect((await page.request.post(`/api/portfolio/import?account=${id}`, {
      data: { csv: 'symbol,quantity,avg price,date\nAAPL,10,100,2025-03-01' },
    })).ok()).toBeTruthy();
    const ledger = path.join(dataDir(), 'portfolio.json'), original = fs.readFileSync(ledger, 'utf8');
    await page.reload();
    await page.locator('#import-btn').click();
    await page.getByRole('button', { name: 'Reconcile IBKR statement' }).click();
    const dialog = page.getByRole('dialog', { name: 'IBKR statement reconciliation' });
    await expect(dialog.getByRole('button', { name: 'Back to import' })).toBeFocused();
    await dialog.getByLabel('FinSight account').selectOption(id);
    await dialog.getByLabel('FinSight balance date').fill(CUTOFF);
    await dialog.getByLabel('IBKR Activity Statement CSV').setInputFiles({
      name: 'synthetic-activity.csv', mimeType: 'text/csv', buffer: Buffer.from(statement({ positionQuantity: '11' })),
    });
    const compare = dialog.getByRole('button', { name: 'Compare balances' });
    await expect(compare).toBeDisabled();
    await dialog.getByRole('checkbox').check();
    await compare.click();
    await expect(dialog.getByRole('status')).toContainText('Comparison complete');
    await expect(dialog.getByRole('row', { name: /AAPL/ }).getByRole('cell').last().locator('span').last()).toHaveText('difference');
    await expect(dialog.getByRole('row', { name: /AAPL/ }).getByRole('cell').nth(2).locator('span').last()).toHaveText('-1');
    await expect(dialog.getByRole('row', { name: /^USD/ }).getByRole('cell').last().locator('span').last()).toHaveText('match');
    const modality = await dialog.evaluate((el) => ({ width: el.clientWidth, scroll: el.scrollWidth }));
    expect(modality.scroll).toBe(modality.width);
    if (verificationUrl) await dialog.screenshot({ path: info.outputPath('ibkr-reconciliation.png'), animations: 'disabled' });
    const violations = (await new AxeBuilder({ page }).include('#import-modal').analyze()).violations;
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
    await dialog.getByLabel('FinSight balance date').fill('2025-06-29');
    await dialog.getByRole('checkbox').check();
    await compare.click();
    await expect(dialog.getByRole('status')).toContainText('Comparison unavailable');
    await expect(dialog.getByText('Statement cutoff does not match', { exact: false })).toBeVisible();
    expect(fs.readFileSync(ledger, 'utf8')).toBe(original);
    await dialog.getByRole('button', { name: 'Back to import' }).click();
    await expect(page.getByLabel('Holdings CSV')).toBeFocused();
  } finally {
    await page.request.post('/api/accounts/remove', { data: { id } });
  }
});

test('thesis tracker saves a baseline then computes and retains a sourced filing review', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seeded(page);
  const folder = path.join(dataDir(), 'thesis-reviews');
  await page.request.post('/api/theses/save', {
    data: { thesis: { symbol: 'AAPL', role: 'unclassified', triggers: [{ kind: 'business', text: 'Revenue remains above 100' }] } },
  });
  const panel = page.locator('#theses');
  try {
    await page.reload();
    await panel.getByRole('button', { name: 'AAPL', exact: true }).click();
    await panel.getByRole('button', { name: 'Filing review', exact: true }).click();
    await panel.getByRole('button', { name: 'Create baseline' }).click();
    await panel.getByLabel('Filing title').fill('AAPL synthetic Q1');
    await panel.getByLabel('Filing URL').fill('https://example.test/aapl/q1');
    await panel.getByLabel('Filing date').fill('2025-04-30');
    await panel.getByLabel('Metric name 1').fill('Revenue');
    await panel.getByLabel('Reported value 1').fill('110');
    await panel.getByLabel('Period start 1').fill('2025-01-01');
    await panel.getByLabel('Period end 1').fill('2025-03-31');
    await panel.getByLabel('Trigger direction 1').selectOption('<=');
    await panel.getByLabel('Trigger threshold 1').fill('100');
    await panel.getByRole('button', { name: 'Preview review' }).click();
    await expect(panel.getByText('First baseline. Save it to compare a later filing.')).toBeVisible();
    await panel.getByRole('button', { name: 'Save as baseline' }).click();
    await expect(panel.getByText('Saved review history')).toBeVisible();
    await panel.getByRole('button', { name: 'Review a filing' }).click();
    await panel.getByRole('button', { name: 'Load latest SEC filing' }).click();
    await expect(panel.getByLabel('Reported value 1')).toHaveValue('95');
    await panel.getByRole('button', { name: 'Preview review' }).click();
    const table = panel.getByRole('table', { name: 'Metric changes' });
    await expect(table).toContainText('Trigger met');
    await expect(table).toContainText('-15');
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth }));
    expect(widths.page).toBe(widths.viewport);
    const width = await table.evaluate((el) => el.getBoundingClientRect().width);
    expect(width).toBeLessThan(390);
    await expect(panel.getByRole('link', { name: 'AAPL synthetic 10-Q' })).toHaveAttribute('href', 'https://example.test/aapl/q2');
    if (verificationUrl) await table.screenshot({ path: info.outputPath('thesis-filing-review.png'), animations: 'disabled' });
    await panel.getByRole('button', { name: 'Save as baseline' }).click();
    await expect(panel.getByText(/AAPL synthetic 10-Q.*Current baseline/)).toBeVisible();
    await page.reload();
    await panel.getByRole('button', { name: 'AAPL', exact: true }).click();
    await panel.getByRole('button', { name: 'Filing review', exact: true }).click();
    await expect(panel.getByRole('table', { name: 'Metric changes' })).toContainText('Trigger met');
    await expect(panel.getByText('AAPL synthetic Q1 · 2025-04-30', { exact: true })).toBeVisible();
  } finally {
    fs.rmSync(path.join(folder, 'AAPL.json'), { force: true });
    await page.request.post('/api/theses/delete', { data: { symbol: 'AAPL' } });
  }
});

test('decision log records a due follow-up and keeps its completed review after source removal', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const folder = path.join(dataDir(), 'records'), record = path.join(folder, 'DECISION_LOG.md');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(record, WAIT_RECORD + EXECUTED_RECORD);
  try {
    await unlock(page);
    const panel = page.locator('#decisions');
    await panel.getByRole('button', { name: WAIT }).click();
    await panel.getByRole('button', { name: 'Plan follow-up' }).click();
    await panel.getByLabel('Review date', { exact: true }).fill('2025-03-01');
    await panel.getByLabel('Planned check 1').fill('Compare published evidence');
    await panel.getByRole('button', { name: 'Save plan' }).click();
    await expect(panel.getByText('Due · 2025-03-01', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Review follow-up' }).click();
    await panel.getByLabel('Outcome 1').selectOption('Insufficient evidence');
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth }));
    expect(widths.page).toBe(widths.viewport);
    await panel.getByLabel('Evidence or gap 1').fill('The company has not published the metric.');
    await panel.getByRole('button', { name: 'Complete follow-up' }).click();
    await expect(panel.getByText('Completed · 2025-03-01', { exact: true })).toBeVisible();
    expect(fs.readFileSync(record, 'utf8')).toBe(WAIT_RECORD + EXECUTED_RECORD);
    fs.writeFileSync(record, EXECUTED_RECORD);
    await page.reload();
    await panel.getByText(/Wait for reporting.*Completed/).click();
    await expect(panel.getByText('Insufficient evidence', { exact: true })).toBeVisible();
    await expect(panel.getByText('Source decision unavailable', { exact: false })).toBeVisible();
    if (verificationUrl) await panel.getByRole('region', { name: 'Follow-ups with unavailable decisions' }).screenshot({ path: info.outputPath('decision-followup.png'), animations: 'disabled' });
  } finally {
    fs.rmSync(record, { force: true });
    fs.rmSync(path.join(dataDir(), 'decision-followups', WAIT + '.json'), { force: true });
  }
});
