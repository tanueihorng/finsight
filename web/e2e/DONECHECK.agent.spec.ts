// FEAT-025: the done check's label shows under the answer, live and after reload.
import { test, expect, type Page } from '@playwright/test';
import { seeded } from './helpers';

const input = (page: Page) => page.locator('.agent-input:visible');
const lastTurn = (page: Page) => page.locator('.agent-turn:visible').last();
async function send(page: Page, text: string) { await input(page).fill(text); await input(page).press('Enter'); }

test('done check labels: Partial warns, Complete is neutral, both replay after reload', async ({ page }) => {
  await seeded(page);
  await page.evaluate(() => { localStorage.setItem('finsight-agent-mode', 'side'); localStorage.removeItem('finsight-agent-thread'); });
  await page.reload();
  await page.click('#agent-toggle');
  await expect(input(page)).toBeVisible();
  await send(page, 'cash and loan donecheck');
  const partial = lastTurn(page).locator('.agent-notice', { hasText: 'Done check: Partial' });
  await expect(partial).toHaveText('Done check: Partial. Missing: the loan interest rate.');
  await expect(partial).toHaveClass(/\bwarn\b/);
  await expect(lastTurn(page).locator('.agent-notice', { hasText: 'researching once more' })).not.toHaveClass(/\bwarn\b/);
  await expect(page.locator('.agent-send:visible')).toBeEnabled();
  await send(page, 'cash donecomplete');
  const complete = lastTurn(page).locator('.agent-notice', { hasText: 'Done check: Complete' });
  await expect(complete).toBeVisible();
  await expect(complete).not.toHaveClass(/\bwarn\b/);
  await page.reload(); // a reload starts a new chat; reopen this one from the jump list
  await page.locator('.kx-jump-row', { hasText: 'cash and loan donecheck' }).first().click();
  await expect(page.locator('.agent-notice:visible', { hasText: 'Done check: Partial' })).toHaveClass(/\bwarn\b/);
  await expect(page.locator('.agent-notice:visible', { hasText: 'Done check: Complete' })).not.toHaveClass(/\bwarn\b/);
});
