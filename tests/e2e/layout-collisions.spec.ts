import { expect, test, type Page } from '@playwright/test';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

function overlapArea(a: Rect, b: Rect): number {
  const xOverlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

async function collectRects(page: Page, testIds: string[]): Promise<Record<string, Rect>> {
  const map: Record<string, Rect> = {};
  for (const id of testIds) {
    const loc = page.getByTestId(id);
    await expect(loc, `expected ${id} visible`).toBeVisible();
    const box = await loc.boundingBox();
    expect(box, `boundingBox for ${id}`).not.toBeNull();
    map[id] = {
      x: box!.x,
      y: box!.y,
      width: box!.width,
      height: box!.height,
      right: box!.x + box!.width,
      bottom: box!.y + box!.height,
    };
  }
  return map;
}

function assertZeroPairwiseOverlap(rects: Record<string, Rect>, label: string): void {
  const ids = Object.keys(rects);
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const a = rects[ids[i]!]!;
      const b = rects[ids[j]!]!;
      const area = overlapArea(a, b);
      // Allow 2px rounding tolerance for 1px shared borders.
      const minDim = Math.min(
        Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x)),
        Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)),
      );
      expect(
        minDim <= 2 ? 0 : area,
        `[${label}] unexpected overlap between ${ids[i]} and ${ids[j]} (area=${area.toFixed(1)})`,
      ).toBe(0);
    }
  }
}

async function attachErrorCollectors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  return { consoleErrors, pageErrors };
}

test.describe('CausalFork 4-Viewport Layout, Collision & Parity Gate', () => {
  for (const vp of [
    { name: 'Desktop 1440x900', width: 1440, height: 900, expectMiniMap: true },
    { name: 'Laptop 1280x720', width: 1280, height: 720, expectMiniMap: false },
    { name: 'Tablet 768x1024', width: 768, height: 1024, expectMiniMap: false },
  ]) {
    test(`${vp.name}: zero overlap, zero overflow, DAG ready, zero console errors`, async ({
      page,
    }) => {
      const { consoleErrors, pageErrors } = await attachErrorCollectors(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/?trace=whowhen-demo-01');

      const dag = page.getByTestId('dag-canvas');
      await expect(dag).toHaveAttribute('data-dag-ready', '1', { timeout: 15_000 });
      await expect(page.locator('.react-flow__node').first()).toBeVisible();
      expect(await page.locator('.react-flow__node').count()).toBeGreaterThan(0);

      // Zero horizontal overflow
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1);

      // Pairwise pane non-overlap
      const rects = await collectRects(page, [
        'top-bar',
        'timeline-pane',
        'dag-canvas',
        'inspector-pane',
      ]);
      assertZeroPairwiseOverlap(rects, vp.name);

      // Laptop / Tablet MiniMap guard (< 1360px must hide MiniMap)
      const minimapCount = await page.locator('.react-flow__minimap').count();
      if (!vp.expectMiniMap) {
        if (minimapCount > 0) {
          await expect(page.locator('.react-flow__minimap')).toBeHidden();
        }
      }

      // Telemetry drawer closed by default
      await expect(page.getByTestId('telemetry-drawer')).toHaveCount(0);

      // Ensure React Flow Controls sit cleanly inside dag-canvas without overlapping edges HUD
      const controlsBox = await page.locator('.react-flow__controls').boundingBox();
      expect(controlsBox).not.toBeNull();
      expect(controlsBox!.y + controlsBox!.height).toBeLessThanOrEqual(
        rects['dag-canvas']!.bottom + 2,
      );

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    });
  }

  test('Mobile 390x844: single stage, 56px bottom bar, touch targets >= 44px, inputs >= 16px', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = await attachErrorCollectors(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?trace=whowhen-demo-01');

    const dag = page.getByTestId('dag-canvas');
    await expect(dag).toHaveAttribute('data-dag-ready', '1', { timeout: 15_000 });

    const rects = await collectRects(page, ['top-bar', 'mobile-stage', 'mobile-tab-bar']);
    assertZeroPairwiseOverlap(rects, 'Mobile 390x844');
    expect(Math.round(rects['mobile-tab-bar']!.height)).toBe(56);

    // Zero horizontal overflow
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1);

    // Every tab button >= 44x44
    const tabButtons = page.getByTestId('mobile-tab-bar').locator('button');
    const count = await tabButtons.count();
    expect(count).toBe(4);
    for (let i = 0; i < count; i += 1) {
      const box = await tabButtons.nth(i).boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }

    // Check font-size >= 16px across visible writable controls on Timeline & Eval/ROI tabs
    for (const tabId of ['mobile-tab-timeline', 'mobile-tab-eval'] as const) {
      await page.getByTestId(tabId).click();
      const badInputs = await page.evaluate(() => {
        const els = Array.from(
          document.querySelectorAll<HTMLElement>('input:not([type="range"]), textarea, select'),
        );
        return els
          .filter((el) => {
            const style = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0;
          })
          .map((el) => ({
            tag: el.tagName,
            id: el.id || el.getAttribute('data-testid') || 'unnamed',
            fontSize: Number.parseFloat(window.getComputedStyle(el).fontSize),
          }))
          .filter((x) => x.fontSize < 16);
      });
      expect(badInputs, `inputs < 16px on ${tabId}`).toEqual([]);
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Interactive: Timeline->Inspector sync, Cedar Lab WASM vs IR PARITY MATCH, and ROI ?roi= permalink restore', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = await attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/?trace=whowhen-demo-01');

    await expect(page.getByTestId('dag-canvas')).toHaveAttribute('data-dag-ready', '1', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('provenance-badge')).toHaveText('Precomputed Baseline');

    // Click Step 0 in timeline -> Inspector updates to Step 0
    await page.getByTestId('timeline-step-0').click();
    await expect(page.getByTestId('inspector-pane')).toContainText('Step 0');

    // Cedar Policy Lab: lazy-load @cedar-policy/cedar-wasm/web and assert PARITY MATCH
    await page.getByTestId('inspector-tab-cedar').click();
    await page.getByTestId('cedar-evaluate-btn').click();
    const cedarResult = page.getByTestId('cedar-eval-result');
    await expect(cedarResult).toBeVisible({ timeout: 20_000 });
    await expect(cedarResult).toContainText('PARITY MATCH');

    // Eval & ROI tab: check exact default 59.0% vs 85.9% for p0=0.90, p1=0.97, k=5
    await page.getByTestId('inspector-tab-eval').click();
    await expect(page.getByTestId('roi-baseline-pct')).toHaveText('59.0%');
    await expect(page.getByTestId('roi-protected-pct')).toHaveText('85.9%');

    // Update k and copy ?roi= permalink, then reload and verify state restores
    const kSlider = page.getByTestId('eval-roi-content').locator('input[type="range"]').nth(2);
    await kSlider.fill('8');
    await kSlider.dispatchEvent('input');
    await page.getByTestId('copy-roi-permalink-btn').click();
    const permalink = (await page.getByTestId('roi-permalink-value').textContent()) ?? '';
    expect(permalink).toContain('roi=');

    await page.goto(permalink);
    await expect(page.getByTestId('dag-canvas')).toHaveAttribute('data-dag-ready', '1', {
      timeout: 15_000,
    });
    await page.getByTestId('inspector-tab-eval').click();
    await expect(page.getByTestId('roi-baseline-pct')).toHaveText('43.0%'); // 0.90^8 = 43.0%
    await expect(page.getByTestId('roi-protected-pct')).toHaveText('78.4%'); // 0.97^8 = 78.4%

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
