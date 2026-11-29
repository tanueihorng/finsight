// FEAT-017 Thesis tracker on the seeded demo portfolio while a held currency has
// no exchange rate to base. The amount would be counted one-for-one, so every
// weight is of a wrong total: the panel shows none and names the currency.
import { test, expect } from '@playwright/test';
import { seeded } from './helpers';

test('Theses show no weights and name the currency while an exchange rate is missing', async ({ page }) => {
  await seeded(page);
  const panel = page.locator('#theses');
  const weights = panel.locator('.th-tbl tbody tr td:nth-child(3)');
  // The fake market has no KZT rate, so this cash cannot be converted to SGD.
  await page.request.post('/api/cash?base=SGD', { data: { ccy: 'KZT', amount: 1000 } });
  try {
    await page.reload();
    await panel.scrollIntoViewIfNeeded();
    await expect(panel.locator('[data-testid=theses-notes]')).toHaveText('No exchange rate for KZT to SGD, so weights and max-weight checks are not shown until it is available.');
    await expect(weights.first()).toBeVisible();
    expect(new Set(await weights.allTextContents())).toEqual(new Set(['—']));
  } finally {
    await page.request.post('/api/cash?base=SGD', { data: { ccy: 'KZT', amount: 0 } });
  }
  await page.reload();
  await panel.scrollIntoViewIfNeeded();
  await expect(weights.first()).toHaveText(/^\d/);
  await expect(panel.locator('[data-testid=theses-notes]')).toHaveCount(0);
});
