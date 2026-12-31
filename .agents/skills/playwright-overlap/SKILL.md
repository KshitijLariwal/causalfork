---
name: playwright-overlap
description: >-
  Runs headless Playwright layout verification across Desktop (1440x900),
  Laptop (1280x720), Tablet (768x1024), and Mobile (390x844) to catch pane
  overlap, horizontal overflow, console errors, and mobile input zoom issues.
---

# Playwright 4-Viewport Overlap & Hygiene Gate

Use this skill after any change to `apps/web/` or `tests/e2e/` and before closing frontend sprints.

## Target Viewports

| Label | Size | Key Checks |
| :--- | :--- | :--- |
| Desktop | `1440×900` | `48px` top bar, 3-pane horizontal layout (`22% / 48% / 30%`) |
| Laptop | `1280×720` | Drawer closed by default, MiniMap hidden (`< 1360px`), HITL gate in Right tab |
| Tablet | `768×1024` | 2-pane vertical layout, no clipped panels |
| Mobile | `390×844` | Single stage + `56px` bottom tab bar, targets `>= 44px`, inputs `>= 16px` |

## Checks to Assert per Viewport

1. **Zero Console & Page Errors:** Fail on any `pageerror` or `console.error` event.
2. **DAG Readiness:** Wait for `[data-dag-ready="1"]` before measuring bounding boxes on views displaying the DAG.
3. **Zero Horizontal Overflow:** Assert `document.documentElement.scrollWidth <= window.innerWidth + 1`.
4. **Zero Sibling Pane Overlap:** Query top-level workbench panes and interactive overlays via `getBoundingClientRect()`. Confirm zero unintended intersection area (`> 1px`) between non-nested sibling panes (e.g., Right Inspector, Top Bar, Bottom Tab Bar, DAG canvas, or floating HITL gates).
5. **Laptop MiniMap Guard:** At `1280×720`, confirm `.react-flow__minimap` is absent or hidden (`display: none` / zero area).
6. **Mobile Touch & Font-Size Guard:** At `390×844`, confirm interactive controls have `width >= 44 && height >= 44` (or documented inline text link exceptions) and every writable `input`, `textarea`, and `select` has computed `fontSize >= 16`.

## Run & Verify

1. Start the built preview server or let Playwright `webServer` manage it.
2. Execute the suite:
   ```bash
   npx playwright test tests/e2e/layout-overlap.spec.ts
   ```
3. Verify exit code `0` and zero skipped viewport matrix cases.
4. Keep `playwright-report/` and `test-results/` untracked (covered by `.gitignore`).
