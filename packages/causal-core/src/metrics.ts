/**
 * Exact unbiased hypergeometric pass@k estimator: 1 - C(n - c, k) / C(n, k).
 * Evaluated via iterative product to prevent factorial overflow.
 */
export function passAtK(n: number, c: number, k: number): number {
  if (n <= 0 || k <= 0) return 0;
  if (k > n) return c > 0 ? 1 : 0;
  if (n - c < k) return 1;
  if (c <= 0) return 0;

  let probAllFail = 1;
  for (let i = 0; i < k; i += 1) {
    probAllFail *= (n - c - i) / (n - i);
  }
  return 1 - probAllFail;
}

/**
 * Exact unbiased hypergeometric pass^k estimator: C(c, k) / C(n, k).
 * Evaluated via iterative product to avoid naive plug-in bias (c/n)^k.
 */
export function passPowerK(n: number, c: number, k: number): number {
  if (n <= 0 || k <= 0) return 0;
  if (c < k || k > n) return 0;

  let probAllPass = 1;
  for (let i = 0; i < k; i += 1) {
    probAllPass *= (c - i) / (n - i);
  }
  return probAllPass;
}

/**
 * Naive biased plug-in (c/n)^k kept purely for contrast/audit reporting.
 */
export function naivePassPowerK(n: number, c: number, k: number): number {
  if (n <= 0 || k <= 0) return 0;
  return (c / n) ** k;
}

/**
 * Averages a metric computed per task before aggregating across the benchmark.
 */
export function averageTaskMetric<T>(
  tasks: readonly T[],
  computeForTask: (task: T) => number,
): number {
  if (tasks.length === 0) return 0;
  let sum = 0;
  for (const task of tasks) {
    sum += computeForTask(task);
  }
  return sum / tasks.length;
}

export interface CalibrationSample {
  /** Predicted probability in [0, 1]. */
  probability: number;
  /** Binary ground-truth label (0 or 1). */
  label: 0 | 1;
}

/**
 * Computes Expected Calibration Error (ECE) over equal-width bins in [0, 1].
 */
export function computeEce(
  samples: readonly CalibrationSample[],
  numBins = 10,
): number {
  if (samples.length === 0 || numBins <= 0) return 0;
  const counts = new Array<number>(numBins).fill(0);
  const probSums = new Array<number>(numBins).fill(0);
  const labelSums = new Array<number>(numBins).fill(0);

  for (const s of samples) {
    const p = Math.min(1, Math.max(0, s.probability));
    const bin = Math.min(numBins - 1, Math.floor(p * numBins));
    counts[bin] = (counts[bin] ?? 0) + 1;
    probSums[bin] = (probSums[bin] ?? 0) + p;
    labelSums[bin] = (labelSums[bin] ?? 0) + s.label;
  }

  let ece = 0;
  for (let b = 0; b < numBins; b += 1) {
    const count = counts[b] ?? 0;
    if (count === 0) continue;
    const avgProb = (probSums[b] ?? 0) / count;
    const avgLabel = (labelSums[b] ?? 0) / count;
    ece += (count / samples.length) * Math.abs(avgProb - avgLabel);
  }
  return ece;
}

export interface BootstrapCiResult {
  mean: number;
  low: number;
  high: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic seeded bootstrap 95% confidence interval for a numeric sample.
 */
export function bootstrapCi95(
  values: readonly number[],
  iterations = 1000,
  seed = 42,
): BootstrapCiResult {
  if (values.length === 0) {
    return { mean: 0, low: 0, high: 0 };
  }
  const n = values.length;
  const mean = values.reduce((acc, v) => acc + v, 0) / n;
  if (n === 1) {
    return { mean, low: mean, high: mean };
  }

  const rng = mulberry32(seed);
  const resampledMeans = new Float64Array(iterations);

  for (let iter = 0; iter < iterations; iter += 1) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      sum += values[Math.floor(rng() * n)]!;
    }
    resampledMeans[iter] = sum / n;
  }

  resampledMeans.sort();
  const lowIdx = Math.floor(0.025 * (iterations - 1));
  const highIdx = Math.ceil(0.975 * (iterations - 1));

  return {
    mean,
    low: resampledMeans[lowIdx] ?? mean,
    high: resampledMeans[highIdx] ?? mean,
  };
}
