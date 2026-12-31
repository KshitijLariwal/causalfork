import type { ModCueTriple } from './canonicalizer.ts';

export interface DtmcStepScore {
  stepIdx: number;
  stateClass: string;
  transitionProb: number;
  /** Anomalous transition suspiciousness in [0, 1] (offline fallback & primary feature). */
  dtmcSuspicion: number;
}

export interface DtmcModel {
  states: string[];
  transitions: Record<string, Record<string, number>>;
  scores: DtmcStepScore[];
  scoreByStepIdx: Record<number, number>;
}

const ERROR_STATES = new Set([
  'error',
  'schema_drift_breaking',
  'schema_drift_extra',
  'empty',
]);

function tripleStateClass(triple: ModCueTriple): string {
  return `${triple.action}:${triple.state}`;
}

/**
 * Fits a smoothed Discrete-Time Markov Chain over ModCue canonical state/action classes
 * and scores anomalous transition suspiciousness in [0, 1].
 */
export function computeDtmcSuspicion(
  triples: readonly ModCueTriple[],
  smoothingAlpha = 0.25,
): DtmcModel {
  if (triples.length === 0) {
    return { states: [], transitions: {}, scores: [], scoreByStepIdx: {} };
  }

  const stateClasses = triples.map(tripleStateClass);
  const uniqueStates = [...new Set(stateClasses)].sort();
  const stateCount = Math.max(1, uniqueStates.length);

  // Count transitions
  const counts = new Map<string, Map<string, number>>();
  const outTotals = new Map<string, number>();

  for (const s of uniqueStates) {
    counts.set(s, new Map());
    outTotals.set(s, 0);
  }

  for (let i = 1; i < stateClasses.length; i += 1) {
    const prev = stateClasses[i - 1]!;
    const curr = stateClasses[i]!;
    const row = counts.get(prev)!;
    row.set(curr, (row.get(curr) ?? 0) + 1);
    outTotals.set(prev, (outTotals.get(prev) ?? 0) + 1);
  }

  // Build smoothed transition matrix P(s' | s)
  const transitions: Record<string, Record<string, number>> = {};
  for (const prev of uniqueStates) {
    const row = counts.get(prev)!;
    const denom = (outTotals.get(prev) ?? 0) + smoothingAlpha * stateCount;
    const probs: Record<string, number> = {};
    for (const curr of uniqueStates) {
      const p = ((row.get(curr) ?? 0) + smoothingAlpha) / denom;
      probs[curr] = Number(p.toFixed(6));
    }
    transitions[prev] = probs;
  }

  const scores: DtmcStepScore[] = [];
  const scoreByStepIdx: Record<number, number> = {};

  for (let i = 0; i < triples.length; i += 1) {
    const triple = triples[i]!;
    const currClass = stateClasses[i]!;
    const prevClass = i > 0 ? stateClasses[i - 1]! : null;

    const transitionProb =
      prevClass !== null ? (transitions[prevClass]?.[currClass] ?? 1 / stateCount) : 1 / stateCount;

    // Base rarity signal: lower transition probability -> higher suspiciousness
    let suspicion = 1 - transitionProb;

    // Boost known anomaly state classes so clear failures surface cleanly even in short traces
    if (triple.state === 'schema_drift_breaking') {
      suspicion = Math.max(suspicion, 0.9);
    } else if (triple.state === 'error') {
      suspicion = Math.max(suspicion, 0.78);
    } else if (triple.state === 'schema_drift_extra' || triple.state === 'empty') {
      suspicion = Math.max(suspicion, 0.62);
    } else if (triple.state === 'retry' && prevClass === currClass) {
      // Detect tight retry self-loops
      suspicion = Math.min(1, suspicion + 0.15);
    } else if (triple.state === 'ok' && (prevClass === null || !ERROR_STATES.has(triples[i - 1]!.state))) {
      suspicion *= 0.35;
    }

    const clamped = Number(Math.min(1, Math.max(0, suspicion)).toFixed(6));
    scores.push({
      stepIdx: triple.stepIdx,
      stateClass: currClass,
      transitionProb: Number(transitionProb.toFixed(6)),
      dtmcSuspicion: clamped,
    });
    scoreByStepIdx[triple.stepIdx] = clamped;
  }

  return {
    states: uniqueStates,
    transitions,
    scores,
    scoreByStepIdx,
  };
}
