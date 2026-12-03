import { expect, test } from '@playwright/test';

test.describe('Commission Quote App E2E', () => {
  test('generates a live quote through the built SPA, BFF, and mock vendor without exposing api-key', async ({
    page,
  }) => {
    const outgoingHeaders: Record<string, string>[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/quotes')) {
        outgoingHeaders.push(req.headers());
      }
    });

    await page.goto('/');
    await page.getByLabel(/loan amount/i).fill('500,000');
    await page.getByLabel(/loan term/i).fill('360');
    await page.getByLabel(/risk band/i).selectOption('MEDIUM');
    await page.getByRole('button', { name: /generate quote/i }).click();

    await expect(page.getByText('0.65%')).toBeVisible();
    await expect(page.getByText('$3,250.00')).toBeVisible();
    expect(outgoingHeaders).toHaveLength(1);
    expect(outgoingHeaders[0]).not.toHaveProperty('api-key');
  });

  test('blocks invalid inputs client-side without calling /api/quotes', async ({ page }) => {
    let apiCalls = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/quotes')) apiCalls += 1;
    });

    await page.goto('/');
    await page.getByLabel(/loan amount/i).fill('50');
    await page.getByLabel(/loan term/i).fill('1.5');
    await page.getByRole('button', { name: /generate quote/i }).click();

    await expect(page.getByText(/at least \$1,000/i)).toBeVisible();
    await expect(page.getByText(/whole number of months/i)).toBeVisible();
    await expect(page.getByText(/choose a risk band/i)).toBeVisible();
    expect(apiCalls).toBe(0);
  });

  test('displays reference ID on transient 503 and recovers via Try again against the live backend', async ({
    page,
  }) => {
    let failOnce = true;
    await page.route('**/api/quotes', async (route) => {
      if (failOnce) {
        failOnce = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          headers: { 'x-request-id': 'e2e-ref-1', 'retry-after': '1' },
          body: JSON.stringify({
            error: {
              code: 'UPSTREAM_UNAVAILABLE',
              message: 'The quote service is temporarily unavailable. Please try again.',
              requestId: 'e2e-ref-1',
            },
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto('/');
    await page.getByLabel(/loan amount/i).fill('100000');
    await page.getByLabel(/loan term/i).fill('24');
    await page.getByLabel(/risk band/i).selectOption('HIGH');
    await page.getByRole('button', { name: /generate quote/i }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toContainText('temporarily unavailable');
    await expect(alert).toContainText('Reference: e2e-ref-1');

    await page.getByRole('button', { name: /try again/i }).click();
    await expect(page.getByText('0.8%')).toBeVisible();
    await expect(page.getByText('$800.00')).toBeVisible();
  });
});
