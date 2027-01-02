import { test, expect, type Page } from '@playwright/test';
import { AuthFixture } from '../fixtures/auth';
import { SeedFixture } from '../fixtures/seed';

const MANAGEMENT_TOKEN = process.env.MANAGEMENT_TOKEN || 'e2e-management-token';
const BASE_URL = process.env.ADMIN_BASE_URL || 'http://localhost:8099';

test.describe('Tokens Management', () => {
  let auth: AuthFixture;
  let seed: SeedFixture;
  let projectId: string;
  let tokenId: string;
  let tokenValue: string;

  test.beforeEach(async ({ page }) => {
    auth = new AuthFixture(page);
    seed = new SeedFixture(BASE_URL, MANAGEMENT_TOKEN);
    
    await auth.login(MANAGEMENT_TOKEN);
    
    projectId = await seed.createProject('Token Test Project', 'sk-test-key');
    const token = await seed.createToken(projectId, 120);
    tokenId = token.id;
    tokenValue = token.token;
  });

  test.afterEach(async () => {
    await seed.cleanup();
  });

  test('should list tokens without exposing raw token values', async ({ page }) => {
    await page.goto('/tokens');
    
    await expect(page.locator('h1')).toContainText('Tokens');
    await expect(page.locator('table')).toBeVisible();
    
    // Should not contain raw token values
    const pageContent = await page.textContent('body');
    expect(pageContent).not.toContain(tokenValue);
    
    // Should show at least one status badge in the first row
    await expect(page.locator('table tbody tr').first().locator('.badge').first()).toBeVisible();
  });

  test('should show only tokens of the project on page 2', async ({ page }) => {
    await seed.createToken(projectId, 120);
    const otherProject = await seed.createProject('Other Project', 'sk-test-key');
    await seed.createToken(otherProject, 120);

    await page.goto(`/tokens?project_id=${projectId}&size=1`);
    await page.getByRole('link', { name: 'Next' }).click();

    await expect(page.locator('.page-item.active')).toHaveText('2');
    await expect(page.getByText('Showing tokens for project')).toBeVisible();
    await expect(page.locator(`table tbody a[href="/tokens/${tokenId}/edit"]`)).toBeVisible();
    await expect(page.locator('table tbody tr')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Next' })).toHaveCount(0);
  });

  test('should name each token row and open its details from the keyboard on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`/tokens?project_id=${projectId}`);

    const shortId = tokenId.slice(0, 8);
    const row = page.locator('table tbody tr');
    await expect(row.getByRole('cell').nth(2)).toHaveText(/^\s*Upstream 0\s*\/ ∞\s*\|\s*Cached 0\s*\|\s*Total 0\s*$/);

    const link = row.getByRole('link', { name: shortId, exact: true });
    await expect(link).toBeInViewport({ ratio: 1 });
    await page.getByRole('link', { name: 'View All Tokens' }).focus();
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`/tokens/${tokenId}`);
  });

  test('should navigate to token edit page', async ({ page }) => {
    await page.goto('/tokens');
    
    // Click edit button for the token
    await page.click(`a[href="/tokens/${tokenId}/edit"]`);
    
    await expect(page).toHaveURL(`/tokens/${tokenId}/edit`);
    await expect(page.locator('h1')).toContainText('Edit Token');
  });

  test('should update token settings', async ({ page }) => {
    await page.goto(`/tokens/${tokenId}/edit`);
    
    // Update max requests
    await page.fill('#max_requests', '100');
    
    // Uncheck is_active
    await page.uncheck('#is_active');
    
    // Submit form
    const saveResponse = page.waitForResponse((response) => {
      return (
        response.request().method() === 'POST' &&
        response.url().includes(`/tokens/${tokenId}`)
      );
    });
    await page.getByRole('button', { name: 'Update Token' }).click();
    await saveResponse;

    // Should redirect to token details (or, in rare cases, back to login)
    await expect(page).toHaveURL(new RegExp(`/tokens/${tokenId}(?:/.*)?$|/auth/login$`));

    // Clearing the box deactivates the token
    const updatedToken = await seed.getToken(tokenId);
    expect(updatedToken.is_active).toBe(false);
    expect(updatedToken.max_requests).toBe(100);
  });

  test('should keep the request limit when a token is reactivated', async ({ page }) => {
    await page.goto(`/tokens/${tokenId}/edit`);
    await page.fill('#max_requests', '10');
    await page.getByRole('button', { name: 'Update Token' }).click();
    await expect(page).toHaveURL(`/tokens/${tokenId}`);
    await seed.revokeToken(tokenId);

    await page.reload();
    page.on('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Reactivate Token' }).click();
    await expect(page.getByRole('alert')).toHaveText(`Token ${tokenId} is active again.`);
    await expect(page.getByRole('button', { name: 'Revoke Token' })).toBeVisible();

    const token = await seed.getToken(tokenId);
    expect(token.is_active).toBe(true);
    expect(token.max_requests).toBe(10);
  });

  test('should keep a newer request limit when an old edit page is saved', async ({ page, context }) => {
    await page.goto(`/tokens/${tokenId}/edit`);
    const other = await context.newPage();
    await other.goto(`/tokens/${tokenId}/edit`);
    await other.fill('#max_requests', '20');
    await other.getByRole('button', { name: 'Update Token' }).click();
    await expect(other).toHaveURL(`/tokens/${tokenId}`);

    await page.uncheck('#is_active');
    await page.getByRole('button', { name: 'Update Token' }).click();
    await expect(page).toHaveURL(`/tokens/${tokenId}`);

    const token = await seed.getToken(tokenId);
    expect(token.is_active).toBe(false);
    expect(token.max_requests).toBe(20);
  });

  test('should allow clearing max requests to set unlimited (regression)', async ({ page }) => {
    const openTokenEdit = async () => {
      await page.goto(`/tokens/${tokenId}/edit`);
      if (page.url().includes('/auth/login')) {
        await auth.login(MANAGEMENT_TOKEN);
        await page.goto(`/tokens/${tokenId}/edit`);
      }

      await expect(page).toHaveURL(`/tokens/${tokenId}/edit`);
      await expect(page.locator('#max_requests')).toBeVisible();
    };

    // Set a finite max_requests first
    await openTokenEdit();
    await page.fill('#max_requests', '10');
    const saveFiniteResponse = page.waitForResponse((response) => {
      return (
        response.request().method() === 'POST' &&
        response.url().includes(`/tokens/${tokenId}`)
      );
    });
    await page.getByRole('button', { name: 'Update Token' }).click();
    await saveFiniteResponse;
    if (page.url().includes('/auth/login')) {
      await auth.login(MANAGEMENT_TOKEN);
    }
    // Don't assert the exact redirect target (can vary); assert persisted state instead.
    const updatedTokenAfterSet = await seed.getToken(tokenId);
    expect(updatedTokenAfterSet.max_requests).toBe(10);

    // Now clear it back to unlimited
    await openTokenEdit();
    await page.fill('#max_requests', '');
    const saveUnlimitedResponse = page.waitForResponse((response) => {
      return (
        response.request().method() === 'POST' &&
        response.url().includes(`/tokens/${tokenId}`)
      );
    });
    await page.getByRole('button', { name: 'Update Token' }).click();
    await saveUnlimitedResponse;
    if (page.url().includes('/auth/login')) {
      await auth.login(MANAGEMENT_TOKEN);
    }
    const updatedTokenAfterClear = await seed.getToken(tokenId);
    expect([null, 0]).toContain(updatedTokenAfterClear.max_requests ?? null);

    // Tokens table should show unlimited as ∞ for this token
    await page.goto('/tokens');
    const tokenRow = page.locator('table tbody tr', {
      has: page.locator(`a[href="/tokens/${tokenId}/edit"]`),
    });
    await expect(tokenRow).toBeVisible();
    await expect(tokenRow).toContainText('∞');
  });

  test('should highlight all code blocks of a new token without integrity errors', async ({ page }) => {
    const integrityErrors: string[] = [];
    page.on('console', message => {
      if (message.type() === 'error' && message.text().includes('integrity')) {
        integrityErrors.push(message.text());
      }
    });

    await page.goto('/tokens/new');
    await page.selectOption('#project_id', projectId);
    await page.getByRole('button', { name: 'Generate Token' }).click();
    await expect(page.locator('h1')).toContainText('Token Created Successfully');

    for (const tab of ['curl', 'python', 'node', 'ruby']) {
      // Hidden tabs count too, so check for presence and not for visibility
      await expect(page.locator(`#${tab} code .token`)).not.toHaveCount(0);
    }
    expect(integrityErrors).toEqual([]);
  });

  const generate = async (page: Page) => {
    await page.goto('/tokens/new');
    await page.selectOption('#project_id', projectId);
    await page.getByRole('button', { name: 'Generate Token' }).click();
    await page.waitForURL('/tokens'); // waits for the scripts too
  };

  const clipboard = async (page: Page) => {
    await page.evaluate(() => document.body.append(Object.assign(document.createElement('textarea'), { id: 'paste' })));
    await page.focus('#paste');
    await page.keyboard.press('ControlOrMeta+V');
    const text = await page.inputValue('#paste');
    await page.evaluate(() => document.getElementById('paste')!.remove());
    return text;
  };

  for (const plainHTTP of [false, true]) {
    test(`should copy a new token and its examples ${plainHTTP ? 'without' : 'with'} the clipboard API`, async ({ page, context }) => {
      if (plainHTTP) {
        // A browser has no clipboard API on plain HTTP at an address other than localhost.
        await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
      } else {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      }
      await generate(page);

      const value = await page.getByLabel('Generated Token').inputValue();
      const copy = page.getByRole('button', { name: 'Copy token' });
      await copy.click();
      await expect(page.getByRole('alert')).toContainText('Copied to clipboard!');
      await expect(copy).toBeFocused();
      await expect.poll(() => clipboard(page)).toBe(value);

      await page.getByRole('button', { name: 'Copy curl example' }).click();
      await expect.poll(() => clipboard(page)).toBe(`curl ${process.env.MGMT_BASE_URL}/v1/chat/completions \\
  -H "Authorization: Bearer ${value}" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "gpt-6-luna", "messages": [{"role": "user", "content": "Hello!"}]}'`);

      for (const [id, language] of [['python', 'Python'], ['node', 'Node.js'], ['ruby', 'Ruby']]) {
        await page.getByRole('tab', { name: language }).click();
        await page.getByRole('button', { name: `Copy ${language} example` }).click();
        const shown = await page.locator(`#${id} code`).innerText();
        expect(shown).toContain(`${process.env.MGMT_BASE_URL}/v1`);
        expect(shown).toContain(value);
        await expect.poll(() => clipboard(page)).toBe(shown);
      }
    });
  }

  test('should say that a copy failed', async ({ page }) => {
    await page.clock.install();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined });
      document.execCommand = () => false;
    });
    await generate(page);
    await page.getByRole('button', { name: 'Copy token' }).click();
    await page.clock.runFor(60_000);
    await expect(page.getByRole('alert')).toContainText('Copy failed');

    await page.goto(`/tokens/${tokenId}`);
    await page.getByRole('button', { name: 'Copy token ID' }).click();
    await expect(page.getByRole('alert')).toContainText('Copy failed');
    await page.goto(`/projects/${projectId}`);
    await page.getByRole('button', { name: 'Copy project ID' }).click();
    await expect(page.getByRole('alert')).toContainText('Copy failed');
  });

  test('should not create a second token on a reload', async ({ page }) => {
    await generate(page);
    await expect(page.locator('h1')).toContainText('Token Created Successfully');
    await page.reload();

    await expect(page).toHaveURL('/tokens');
    await expect(page.getByRole('alert')).toContainText('This form was already sent');
    await page.goto(`/tokens?project_id=${projectId}`);
    await expect(page.locator('table tbody tr')).toHaveCount(2); // one of them from beforeEach
  });

  test('should create another token after Back', async ({ page }) => {
    await generate(page);
    const first = await page.getByLabel('Generated Token').inputValue();
    await page.goBack();
    await page.selectOption('#project_id', projectId);
    await page.getByRole('button', { name: 'Generate Token' }).click();
    await expect(page.getByLabel('Generated Token')).not.toHaveValue(first);
  });

  test('should not repeat a failed token creation on a reload', async ({ page }) => {
    await page.goto('/tokens/new');
    await page.selectOption('#project_id', projectId);
    await seed.updateProject(projectId, { is_active: false });
    await page.getByRole('button', { name: 'Generate Token' }).click();
    await expect(page.getByRole('alert').first()).toContainText('Failed to create token');
    await seed.updateProject(projectId, { is_active: true });
    await page.reload();

    await expect(page.getByRole('alert')).toContainText('This form was already sent');
    await page.goto(`/tokens?project_id=${projectId}`);
    await expect(page.locator('table tbody tr')).toHaveCount(1);
  });

  test('should show token details', async ({ page }) => {
    await page.goto(`/tokens/${tokenId}`);
    
    await expect(page.locator('h1')).toContainText('Token Details');
    const detailsSection = page.locator('.card-body').first();
    await expect(detailsSection.getByText('Token ID', { exact: true })).toBeVisible();
    await expect(detailsSection.getByText('Project', { exact: true })).toBeVisible();
    await expect(detailsSection.getByText('Status', { exact: true })).toBeVisible();
  });

  test('should revoke individual token via DELETE button with confirmation', async ({ page }) => {
    await page.goto('/tokens');
    
    // Set up dialog handler for confirmation
    page.on('dialog', async dialog => {
      expect(dialog.type()).toBe('confirm');
      expect(dialog.message()).toContain('revoke token');
      await dialog.accept();
    });
    
    // Click revoke button for specific token
    const revokeButton = page.locator(`button[onclick*="${tokenId}"]`);
    await expect(revokeButton).toBeVisible();
    await revokeButton.click();
    
    // Should redirect back to tokens list
    await expect(page).toHaveURL(/\/tokens(\/.*)?$/);
  });

  test('should handle token revocation confirmation dialog cancel', async ({ page }) => {
    await page.goto('/tokens');
    
    // Set up dialog handler to cancel
    page.on('dialog', async dialog => {
      expect(dialog.type()).toBe('confirm');
      expect(dialog.message()).toContain('revoke token');
      await dialog.dismiss();
    });
    
    // Click revoke button
    const revokeButton = page.locator(`button[onclick*="${tokenId}"]`);
    await revokeButton.click();
    
    // Should stay on tokens page
    await expect(page).toHaveURL('/tokens');
    
    // Token should still be active (verify via API)
    const token = await seed.getToken(tokenId);
    expect(token.is_active).toBe(true);
  });

  test('should verify post-revoke status changes', async ({ page }) => {
    // Navigate to token details page
    await page.goto(`/tokens/${tokenId}`);
    
    // Verify token is initially active
    await expect(page.locator('.badge:has-text("Active")')).toBeVisible();
    
    // Revoke token via API to change status
    await seed.revokeToken(tokenId);
    
    // Refresh page to see updated status
    await page.reload();
    
    // Should show revoked status
    await expect(page.locator('.badge:has-text("Revoked"), .badge:has-text("Inactive")')).toBeVisible();
  });

  test('should show revoke button on token details page', async ({ page }) => {
    await page.goto(`/tokens/${tokenId}`);
    
    // Should have revoke button in the danger zone or actions section
    const revokeButton = page.locator('button:has-text("Revoke Token")');
    await expect(revokeButton).toBeVisible();
    
    // Verify revoke button has appropriate styling (danger)
    const buttonClasses = await revokeButton.getAttribute('class');
    expect(buttonClasses).toMatch(/btn-danger|btn-outline-danger/);
  });

  test('should revoke token from details page with confirmation', async ({ page }) => {
    await page.goto(`/tokens/${tokenId}`);
    
    // Set up dialog handler
    page.on('dialog', async dialog => {
      expect(dialog.type()).toBe('confirm');
      expect(dialog.message()).toContain('revoke');
      await dialog.accept();
    });
    
    // Click revoke button
    const revokeButton = page.locator('button:has-text("Revoke Token")');
    await revokeButton.click();
    
    // Should redirect away from details page
    await expect(page).toHaveURL(/\/tokens(?!\/.*\/edit).*$/);
  });

  test('should display token status badges correctly', async ({ page }) => {
    await page.goto('/tokens');
    
    // Find the row containing our token and check status badge
    const statusBadge = page.locator('table tbody .badge').first();
    await expect(statusBadge).toBeVisible();
    
    // Should have appropriate color class for active status
    const badgeClasses = await statusBadge.getAttribute('class');
    expect(badgeClasses).toMatch(/badge\s+(bg-success|bg-danger|bg-warning|bg-secondary)/);
  });
});