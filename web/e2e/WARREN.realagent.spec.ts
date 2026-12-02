import { expect, test } from '@playwright/test';
import { seeded } from './helpers';

test('Warren Mode autocomplete runs a read-only captured thesis and challenge, then replays', async ({ page }) => {
  await seeded(page);
  await page.locator('#agent-toggle').click();
  const input = page.locator('.agent-input:visible');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await input.fill('/war');
  await expect(page.getByText('Warren Mode · review one business as an owner', { exact: true })).toBeVisible();
  await input.fill('/warren AAPL --margin 25');
  const response = page.waitForResponse((res) => res.request().method() === 'POST' && /\/threads\/[^/]+\/messages$/.test(new URL(res.url()).pathname));
  await input.press('Enter');
  const submitted = await response;
  expect(submitted.ok(), await submitted.text()).toBeTruthy();
  const url = submitted.url().replace(/\/messages$/, '');
  const turn = page.locator('.agent-turn:visible').last();
  await expect(turn).toContainText('Warren Mode · AAPL');
  await expect(turn).toContainText('Wait');
  await expect(turn).toContainText('17% first-year growth');
  await expect(turn).toContainText('Intrinsic value per share · $69.23–$111.11');
  await expect(turn).toContainText('Central estimate $90.91');
  await expect(turn).toContainText('Margin of safety · -116.7%');
  await expect(turn).toContainText('Price at your 25% margin · $51.92 per share');
  await expect(turn).toContainText('Strongest counterargument');
  await expect(turn).toContainText('What would change the thesis');
  const thread = await (await page.request.get(url)).json();
  const visible = thread.messages.flatMap((m: { blocks: { kind?: string; text?: string }[] }) => m.blocks);
  expect(visible.some((b: { kind?: string; text?: string }) => b.kind === 'workflow' && b.text === 'warren:2')).toBeTruthy();
  expect(visible.filter((b: { kind?: string }) => b.kind === 'warren_evidence')).toHaveLength(5);
  await page.reload();
  await page.locator('.kx-jump-row', { hasText: '/warren AAPL' }).first().click();
  await expect(page.locator('.agent-turn:visible').last()).toContainText('Strongest counterargument');
  expect(errors).toEqual([]);
});

test('Warren Mode reports filing-linked owner earnings under the supplied maintenance assumptions', async ({ page }) => {
  await seeded(page);
  await page.locator('#agent-toggle').click();
  const input = page.locator('.agent-input:visible');
  await input.fill('/warren AAPL --maintenance 8:12 --working-capital 1:3 --filing https://www.sec.gov/Archives/edgar/data/1/000000000125000001/example.htm');
  await input.press('Enter');
  const result = page.locator('.agent-turn:visible').last();
  await expect(result).toContainText('Owner earnings estimate');
  await expect(result).toContainText('Intrinsic value per share · $73.08–$112.22');
  await expect(result).toContainText('User-supplied assumptions');
  await expect(result.getByRole('link', { name: 'Annual filing' })).toHaveAttribute('href', /example\.htm$/);
});
