export type EpistemicVerdict = 'supported' | 'contradicted' | 'unknown';

export interface TriageStepInput {
  stepIdx: number;
  agentId: string;
  /** Suspicion probability in [0, 1] (from decision model or DTMC fallback). */
  suspicionProb: number;
  /** Normalized causal reach C_impact(t) in [0, 1] (from AE-SCM). */
  causalImpact: number;
  /** Counterfactual uplift multiplier (defaults to 1.0 before fork replay). */
  counterfactualUplift?: number;
  /** Scorer confidence in [0, 1]. Below 0.65 forces epistemic_verdict = "unknown". */
  confidence: number;
  /** Whether required tool receipts / evidence were present for this step. */
  hasRequiredReceipts: boolean;
}

export interface TriageRankedStep {
  stepIdx: number;
  agentId: string;
  suspicionProb: number;
  causalImpact: number;
  counterfactualUplift: number;
  severity: number;
  confidence: number;
  hasRequiredReceipts: boolean;
  epistemic_verdict: EpistemicVerdict;
  rank: number;
}

export const VERIPHY_MIN_CONFIDENCE = 0.65;

/**
 * TRIAGE severity scoring formula:
 * severity(t) = suspicion_prob(t) * (0.4 + 0.6 * causal_impact(t)) * counterfactual_uplift(t)
 */
export function computeTriageSeverity(
  suspicionProb: number,
  causalImpact: number,
  counterfactualUplift = 1.0,
): number {
  const s = Math.min(1, Math.max(0, suspicionProb));
  const c = Math.min(1, Math.max(0, causalImpact));
  const u = Math.max(0, counterfactualUplift);
  return Number((s * (0.4 + 0.6 * c) * u).toFixed(6));
}

/**
 * VeriPhy three-valued epistemic discipline:
 * Never fabricate supported/contradicted when confidence < 0.65 or required receipts are missing.
 */
export function determineEpistemicVerdict(
  suspicionProb: number,
  confidence: number,
  hasRequiredReceipts: boolean,
): EpistemicVerdict {
  if (!hasRequiredReceipts || confidence < VERIPHY_MIN_CONFIDENCE) {
    return 'unknown';
  }
  return suspicionProb >= 0.5 ? 'supported' : 'contradicted';
}

/**
 * Ranks trace steps by descending TRIAGE severity with VeriPhy epistemic abstention.
 */
export function rankTriageSteps(inputs: readonly TriageStepInput[]): TriageRankedStep[] {
  const scored = inputs.map((item) => {
    const uplift = item.counterfactualUplift ?? 1.0;
    const severity = computeTriageSeverity(item.suspicionProb, item.causalImpact, uplift);
    const verdict = determineEpistemicVerdict(
      item.suspicionProb,
      item.confidence,
      item.hasRequiredReceipts,
    );

    return {
      stepIdx: item.stepIdx,
      agentId: item.agentId,
      suspicionProb: Number(Math.min(1, Math.max(0, item.suspicionProb)).toFixed(6)),
      causalImpact: Number(Math.min(1, Math.max(0, item.causalImpact)).toFixed(6)),
      counterfactualUplift: uplift,
      severity,
      confidence: Number(Math.min(1, Math.max(0, item.confidence)).toFixed(6)),
      hasRequiredReceipts: item.hasRequiredReceipts,
      epistemic_verdict: verdict,
      rank: 0,
    };
  });

  scored.sort((a, b) => {
    if (b.severity !== a.severity) return b.severity - a.severity;
    if (b.causalImpact !== a.causalImpact) return b.causalImpact - a.causalImpact;
    return a.stepIdx - b.stepIdx;
  });

  return scored.map((item, idx) => ({ ...item, rank: idx + 1 }));
}
