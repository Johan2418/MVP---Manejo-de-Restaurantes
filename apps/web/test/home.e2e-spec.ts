import { expect, type Page, test } from '@playwright/test';

const identity = {
  principal: { userId: 'user-1', tenantId: 'tenant-1', role: 'ADMIN' },
  memberships: [
    { tenantId: 'tenant-1', tenantName: 'Test tenant', role: 'ADMIN' },
  ],
};

// The browser test runs without the API, so its responses are stubbed.
async function stubApi(page: Page, session: { status: number; json: unknown }) {
  await page.route('**/api/**', async (route) => {
    const isSession = route.request().url().endsWith('/auth/me');
    const { status, json } = isSession ? session : { status: 200, json: [] };
    await route.fulfill({
      status,
      json,
      headers: {
        'access-control-allow-origin': 'http://127.0.0.1:3100',
        'access-control-allow-credentials': 'true',
        'access-control-allow-headers': 'content-type',
      },
    });
  });
}

test('renders the reservations panel with a session', async ({ page }) => {
  await stubApi(page, { status: 200, json: identity });
  await page.goto('/');

  await expect(
    page.getByRole('heading', { name: 'Panel de reservas' }),
  ).toBeVisible();
});

test('shows the new organization after switching', async ({ page }) => {
  const memberships = [
    { tenantId: 'tenant-1', tenantName: 'First', role: 'ADMIN' },
    { tenantId: 'tenant-2', tenantName: 'Second', role: 'STAFF' },
  ];
  const session = {
    status: 200,
    json: { principal: { userId: 'user-1', ...memberships[0] }, memberships },
  };
  await stubApi(page, session);
  await page.route('**/api/auth/tenant', async (route) => {
    session.json.principal = { userId: 'user-1', ...memberships[1] };
    await route.fallback();
  });
  await page.goto('/');

  const selector = page.getByLabel('Organización');
  await selector.selectOption('tenant-2');

  await expect(page.getByText('STAFF')).toBeVisible();
  await expect(selector).toHaveValue('tenant-2');
  await expect(selector).toBeEnabled();
});

test('redirects to login without a session', async ({ page }) => {
  await stubApi(page, { status: 401, json: { message: 'Unauthorized' } });
  await page.goto('/');

  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole('heading', { name: 'Iniciar sesión' }),
  ).toBeVisible();
});
