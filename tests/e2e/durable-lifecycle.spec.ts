import { expect, test } from '@playwright/test';

test.describe('CausalFork Live Durable Lifecycle E2E (Wrangler Dev + DO + D1 + Workflow)', () => {
  test('bootstraps live session, runs WebGPU/WASM scan, ASI04 rugpull, HITL pause/reload/approve, and QuickJS escape block', async ({
    page,
    request,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });

    // 1. Confirm live Worker /api/health returns ok: true
    const healthRes = await request.get('/api/health');
    expect(healthRes.status()).toBe(200);
    const healthBody = (await healthRes.json()) as { ok: boolean };
    expect(healthBody.ok).toBe(true);

    // 2. Boot app and verify live TraceSessionDO bootstrap (?session= in URL)
    await page.goto('/?trace=whowhen-demo-01');
    const dag = page.getByTestId('dag-canvas');
    await expect(dag).toHaveAttribute('data-dag-ready', '1', { timeout: 20_000 });

    await expect
      .poll(() => new URL(page.url()).searchParams.get('session'), { timeout: 15_000 })
      .toBeTruthy();
    const sessionId = new URL(page.url()).searchParams.get('session')!;
    expect(sessionId).toContain('cf-whowhen-demo-01');

    // 3. Lazy WebGPU Semantic Scan (honest SwiftShader or WASM Fallback badge)
    await page.getByTestId('webgpu-scan-btn').click();
    await expect(dag).toHaveAttribute('data-webgpu-ready', '1', { timeout: 20_000 });
    const runtimeBadge = (await page.getByTestId('webgpu-runtime-badge').textContent()) ?? '';
    expect(['Software WebGPU', 'WASM Fallback', 'WebGPU Live']).toContain(runtimeBadge.trim());

    // 4. Trigger Deadbugz MCP Rug Pull (ASI04) and confirm D1 policy_audit_log entry
    await page.getByTestId('audit-drill-button').click();
    await page.getByTestId('drill-item-deadbugz_rugpull').click();

    const auditList = page.getByTestId('cedar-d1-audit-list');
    await expect(auditList).toBeVisible({ timeout: 15_000 });
    await expect(auditList).toContainText('forbid-runtime-rugpull-or-poisoned-manifest');

    const snapAfterAsi04 = await (await request.get(`/api/sessions/${sessionId}`)).json() as {
      auditLog: Array<{ decision: string; reason_policy_ids: string[] }>;
    };
    expect(
      snapAfterAsi04.auditLog.some(
        (r) =>
          r.decision === 'forbid' &&
          r.reason_policy_ids.includes('forbid-runtime-rugpull-or-poisoned-manifest'),
      ),
    ).toBe(true);

    // 5. Trigger Durable HITL Pause -> full page.reload() -> verify survival -> Approve HITL
    await page.getByTestId('audit-drill-button').click();
    await page.getByTestId('drill-item-hitl_pause').click();

    const hitlStatus = page.getByTestId('hitl-status-badge');
    await expect(hitlStatus).toHaveText('waiting_hitl', { timeout: 15_000 });
    const proposedHash = ((await page.getByTestId('hitl-proposed-hash').textContent()) ?? '').trim();
    expect(proposedHash).toMatch(/^[0-9a-f]{64}$/);

    // Full browser reload must restore exact pending HITL gate & SHA-256 hash from DO/D1!
    await page.reload();
    await expect(page.getByTestId('dag-canvas')).toHaveAttribute('data-dag-ready', '1', {
      timeout: 20_000,
    });
    await expect(page.getByTestId('hitl-status-badge')).toHaveText('waiting_hitl', {
      timeout: 15_000,
    });
    expect(((await page.getByTestId('hitl-proposed-hash').textContent()) ?? '').trim()).toBe(
      proposedHash,
    );

    // Approve HITL -> Workflow resumes, completes branch, and records counterfactual continuation
    await page.getByTestId('hitl-approve-btn').click();
    await expect(page.getByTestId('hitl-completed-outcome')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('hitl-completed-outcome')).toContainText('status: completed');

    const finalSnap = (await (await request.get(`/api/sessions/${sessionId}`)).json()) as {
      branches: Array<{ status: string }>;
      branchOutcomes: Array<{ recoveryUplift: number }>;
    };
    expect(finalSnap.branches.some((b) => b.status === 'completed')).toBe(true);
    expect(finalSnap.branchOutcomes.length).toBeGreaterThanOrEqual(1);

    // 6. QuickJS-WASM Sandbox escape vector test (ASI05)
    await page.getByTestId('inspector-tab-eval').click();
    await page.getByTestId('quickjs-escape-btn').click();
    const escapeReceipt = page.getByTestId('quickjs-escape-receipt');
    await expect(escapeReceipt).toBeVisible({ timeout: 20_000 });
    await expect(escapeReceipt).toContainText('SANDBOX_ESCAPE_BLOCKED');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
