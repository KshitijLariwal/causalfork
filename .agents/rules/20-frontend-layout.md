---
trigger: glob
globs: "apps/web/**, tests/e2e/**"
---

# Frontend Layout & Visual Invariants (`CausalFork`)

Apply these rules whenever editing the React workbench UI or Playwright E2E tests.

## 1. Locked Dark IDE Theme
Use the single locked high-contrast dark developer IDE theme (no marketing fluff, no decorative animations):
- Canvas: `#0B1120`
- Panes: `#111827`
- Borders: `#1E293B` (`1px`)
- Primary ink: `#F8FAFC`
- Secondary ink: `#94A3B8`
- Active accent: `#06B6D4`
- Metrics, code, and hashes: `JetBrains Mono`

## 2. 4-Viewport Non-Overlap Contract
- **Desktop (`1440×900`):** `48px` Top Bar + 3-pane horizontal `PanelGroup` — Left `22%` (min `240px`) / Center `48%` (min `440px`) / Right `30%` (min `320px`).
- **Laptop (`1280×720`):** Same 3-pane layout; Bottom Telemetry Drawer closed by default and overlay-docked; React Flow MiniMap hidden below `1360px`; HITL Approval Gate inside a Right Inspector tab (never floating over the DAG).
- **Tablet (`768×1024`):** 2-pane vertical layout.
- **Mobile (`390×844`):** Single stage + `56px` bottom tab bar; touch targets `>= 44px`; writable inputs `font-size >= 16px`.

## 3. Overflow, Shrink & DAG Determinism
- Enforce `min-w-0` and `min-h-0` on every flex and grid pane container.
- Use deterministic `@dagrejs/dagre` layout with fixed `240×84px` node boxes.
- Flip `[data-dag-ready="1"]` only after `fitView` finishes.

## 4. Lazy-Loaded Client ML & Initial Render Budget
- Render the bundled Who&When baseline in `< 1s` without blocking on ONNX or WASM downloads.
- Lazy-load WebGPU embeddings, Rampart PII redactor, and QuickJS-WASM on demand with honest provenance badges (`WebGPU Live`, `WASM Fallback`, `Precomputed Baseline`, `Server Cache Hit` only when `cache_hit === true`, `Live API`, `BYOK`).
- Disable custom live prompt controls in static replay mode.

## 5. Mandatory E2E Gates
- Every UI change must pass headless Playwright zero-overlap, zero-horizontal-overflow, zero-console-error, and mobile `font-size >= 16px` checks across all 4 viewports (see `.agents/skills/playwright-overlap/SKILL.md`).
