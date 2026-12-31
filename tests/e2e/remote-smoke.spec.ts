import { expect, test } from '@playwright/test';

const rawBaseUrl = (process.env.CAUSALFORK_BASE_URL ?? '').trim().replace(/\/+$/, '');

if (!rawBaseUrl) {
  console.error(
    'SKIPPED/MISCONFIGURED: Set CAUSALFORK_BASE_URL=https://<your-worker>.workers.dev before running pnpm run test:e2e:remote',
  );
  process.exit(1);
}

test.use({ baseURL: rawBaseUrl });

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return overlapX > 1 && overlapY > 1;
}

test.describe('CausalFork Remote Production Smoke Gate', () => {
  test('verifies live HTTPS health, quota, layout, ASI04 D1 audit, WebGPU/WASM scan, and QuickJS escape block', async ({
    page,
    request,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
    });

    // 1. /api/health
    const healthRes = await request.get(`${rawBaseUrl}/api/health`);
    expect(healthRes.status()).toBe(200);
    const healthBody = (await healthRes.json()) as {
      ok: boolean;
      bindings: {
        d1: boolean;
        durableObject: boolean;
        workflow: boolean;
        vectorize: boolean;
        ai: boolean;
      };
    };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.bindings.d1).toBe(true);
    expect(healthBody.bindings.durableObject).toBe(true);
    expect(healthBody.bindings.workflow).toBe(true);
    expect(healthBody.bindings.vectorize).toBe(true);
    expect(healthBody.bindings.ai).toBe(true);

    // 2. /api/quota
    const quotaRes = await request.get(`${rawBaseUrl}/api/quota`);
    expect(quotaRes.status()).toBe(200);
    const quotaBody = (await quotaRes.json()) as { heliumRemaining: number };
    expect(quotaBody.heliumRemaining).toBeGreaterThanOrEqual(0);
    expect(quotaBody.heliumRemaining).toBeLessThanOrEqual(15);

    // 3. Browser boot at 1440x900 with zero overlap & live ?session= bootstrap
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${rawBaseUrl}/?trace=whowhen-demo-01`);

    const dag = page.getByTestId('dag-canvas');
    await expect(dag).toHaveAttribute('data-dag-ready', '1', { timeout: 25_000 });

    await expect
      .poll(() => new URL(page.url()).searchParams.get('session'), { timeout: 20_000 })
      .toBeTruthy();
    const sessionId = new URL(page.url()).searchParams.get('session')!;

    const paneIds = ['top-bar', 'timeline-pane', 'dag-canvas', 'inspector-pane'];
    const boxes: Array<{ id: string; rect: { x: number; y: number; width: number; height: number } }> = [];
    for (const id of paneIds) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box, `Missing bounding box for ${id}`).not.toBeNull();
      boxes.push({ id, rect: box! });
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(
          rectsOverlap(boxes[i]!.rect, boxes[j]!.rect),
          `Overlap detected between ${boxes[i]!.id} and ${boxes[j]!.id}`,
        ).toBe(false);
      }
    }

    // 4. Live Deadbugz MCP Rug Pull (ASI04) persisted to D1
    await page.getByTestId('audit-drill-button').click();
    await page.getByTestId('drill-item-deadbugz_rugpull').click();
    const auditList = page.getByTestId('cedar-d1-audit-list');
    await expect(auditList).toBeVisible({ timeout: 20_000 });
    await expect(auditList).toContainText('forbid-runtime-rugpull-or-poisoned-manifest');

    const sessionRes = await request.get(`${rawBaseUrl}/api/sessions/${sessionId}`);
    expect(sessionRes.status()).toBe(200);
    const sessionJson = (await sessionRes.json()) as {
      auditLog: Array<{ decision: string; reason_policy_ids: string[] }>;
    };
    expect(
      sessionJson.auditLog.some(
        (r) =>
          r.decision === 'forbid' &&
          r.reason_policy_ids.includes('forbid-runtime-rugpull-or-poisoned-manifest'),
      ),
    ).toBe(true);

    // 5. WebGPU/WASM semantic scan & QuickJS-WASM escape probe (ASI05)
    await page.getByTestId('webgpu-scan-btn').click();
    await expect(dag).toHaveAttribute('data-webgpu-ready', '1', { timeout: 25_000 });

    await page.getByTestId('inspector-tab-eval').click();
    await page.getByTestId('quickjs-escape-btn').click();
    const receipt = page.getByTestId('quickjs-escape-receipt');
    await expect(receipt).toBeVisible({ timeout: 25_000 });
    await expect(receipt).toContainText('SANDBOX_ESCAPE_BLOCKED');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
