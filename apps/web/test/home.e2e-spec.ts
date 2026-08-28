import { expect, test } from '@playwright/test';

test('renders the public reservations panel', async ({ page }) => {
  await page.goto('/');

  await expect(
    page.getByRole('heading', { name: 'Panel de reservas' }),
  ).toBeVisible();
});
