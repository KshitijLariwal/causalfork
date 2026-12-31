import type { RoiConfig } from '../types.ts';

export const DEFAULT_ROI_CONFIG: RoiConfig = {
  p0: 0.9,
  p1: 0.97,
  k: 5,
  monthlyRuns: 10000,
  costPerRun: 0.45,
  mttrMinutes: 45,
};

export interface RoiMetrics {
  baselineSuccessRate: number;
  protectedSuccessRate: number;
  baselineCostPerSuccess: number;
  protectedCostPerSuccess: number;
  monthlySavings: number;
  mttrReductionMinutes: number;
  mttrReductionPct: number;
}

export function computeRoiMetrics(cfg: RoiConfig): RoiMetrics {
  const p0 = Math.min(0.999, Math.max(0.01, cfg.p0));
  const p1 = Math.min(0.999, Math.max(0.01, cfg.p1));
  const k = Math.max(1, Math.min(50, Math.round(cfg.k)));
  const monthlyRuns = Math.max(1, cfg.monthlyRuns);
  const costPerRun = Math.max(0.01, cfg.costPerRun);
  const mttrMinutes = Math.max(1, cfg.mttrMinutes);

  const baselineSuccessRate = p0 ** k;
  const protectedSuccessRate = p1 ** k;

  const baselineCostPerSuccess = costPerRun / Math.max(0.0001, baselineSuccessRate);
  const protectedCostPerSuccess = costPerRun / Math.max(0.0001, protectedSuccessRate);

  const totalSpendBaseline = monthlyRuns * baselineCostPerSuccess;
  const totalSpendProtected = monthlyRuns * protectedCostPerSuccess;
  const monthlySavings = totalSpendBaseline - totalSpendProtected;

  const baselineFailRate = Math.max(0.0001, 1 - baselineSuccessRate);
  const protectedFailRate = Math.max(0, 1 - protectedSuccessRate);
  const mttrReductionPct = Math.max(
    0,
    Math.min(1, (baselineFailRate - protectedFailRate) / baselineFailRate),
  );
  const mttrReductionMinutes = mttrMinutes * mttrReductionPct;

  return {
    baselineSuccessRate,
    protectedSuccessRate,
    baselineCostPerSuccess,
    protectedCostPerSuccess,
    monthlySavings,
    mttrReductionMinutes,
    mttrReductionPct,
  };
}

export function encodeRoiToQueryParam(cfg: RoiConfig): string {
  const payload = JSON.stringify({
    p0: Number(cfg.p0.toFixed(3)),
    p1: Number(cfg.p1.toFixed(3)),
    k: Math.round(cfg.k),
    mr: Math.round(cfg.monthlyRuns),
    cpr: Number(cfg.costPerRun.toFixed(2)),
    mttr: Math.round(cfg.mttrMinutes),
  });
  return btoa(payload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeRoiFromQueryParam(encoded: string | null): RoiConfig | null {
  if (!encoded) return null;
  try {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const json = atob(padded + '='.repeat(padLen));
    const parsed = JSON.parse(json) as {
      p0?: unknown;
      p1?: unknown;
      k?: unknown;
      mr?: unknown;
      cpr?: unknown;
      mttr?: unknown;
    };
    const p0 = typeof parsed.p0 === 'number' ? parsed.p0 : DEFAULT_ROI_CONFIG.p0;
    const p1 = typeof parsed.p1 === 'number' ? parsed.p1 : DEFAULT_ROI_CONFIG.p1;
    const k = typeof parsed.k === 'number' ? parsed.k : DEFAULT_ROI_CONFIG.k;
    const monthlyRuns = typeof parsed.mr === 'number' ? parsed.mr : DEFAULT_ROI_CONFIG.monthlyRuns;
    const costPerRun = typeof parsed.cpr === 'number' ? parsed.cpr : DEFAULT_ROI_CONFIG.costPerRun;
    const mttrMinutes = typeof parsed.mttr === 'number' ? parsed.mttr : DEFAULT_ROI_CONFIG.mttrMinutes;

    return {
      p0: Math.min(0.99, Math.max(0.5, p0)),
      p1: Math.min(0.99, Math.max(0.5, p1)),
      k: Math.min(20, Math.max(1, Math.round(k))),
      monthlyRuns: Math.min(1_000_000, Math.max(100, Math.round(monthlyRuns))),
      costPerRun: Math.min(100, Math.max(0.01, costPerRun)),
      mttrMinutes: Math.min(600, Math.max(1, Math.round(mttrMinutes))),
    };
  } catch {
    return null;
  }
}
