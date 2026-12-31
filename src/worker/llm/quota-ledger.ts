export const WORKERS_AI_NEURON_SAFETY_CAP = 9_500;
export const WORKERS_AI_NEURON_HARD_CAP = 10_000;
export const DEFAULT_HELIUM_DAILY_RESERVE_CAP = 15;

export interface ProviderQuotaUsage {
  providerKey: string;
  windowDate: string;
  resetTimezone: '08:00 UTC (Pacific midnight)' | '00:00 UTC';
  requestsUsed: number;
  tokensOrNeuronsUsed: number;
}

export interface QuotaSnapshot {
  generatedAt: string;
  heliumCap: number;
  heliumUsed: number;
  heliumRemaining: number;
  heliumWindowDate: string;
  workersAiNeuronsCap: number;
  workersAiNeuronsUsed: number;
  workersAiNeuronsRemaining: number;
  workersAiWindowDate: string;
  providers: ProviderQuotaUsage[];
}

export function parseHeliumCap(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_HELIUM_DAILY_RESERVE_CAP;
  }
  return parsed;
}

/**
 * Returns the YYYY-MM-DD quota window aligned to Pacific midnight (08:00 UTC).
 */
export function getPacificWindowDate(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() - 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Returns the YYYY-MM-DD quota window aligned to 00:00 UTC.
 */
export function getUtcWindowDate(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function isPacificResetProvider(providerKey: string): boolean {
  return providerKey.startsWith('ai_studio_') || providerKey === 'gemini_helium';
}

export function getWindowDateForProvider(providerKey: string, now: Date = new Date()): string {
  return isPacificResetProvider(providerKey)
    ? getPacificWindowDate(now)
    : getUtcWindowDate(now);
}

export function getResetLabel(providerKey: string): '08:00 UTC (Pacific midnight)' | '00:00 UTC' {
  return isPacificResetProvider(providerKey) ? '08:00 UTC (Pacific midnight)' : '00:00 UTC';
}

/**
 * Atomically increments requests_used and tokens_or_neurons_used in D1 quota_ledger.
 */
export async function recordQuotaUsage(
  db: D1Database,
  providerKey: string,
  requestsDelta = 1,
  tokensOrNeuronsDelta = 0,
  now: Date = new Date(),
): Promise<void> {
  const windowDate = getWindowDateForProvider(providerKey, now);
  await db
    .prepare(
      `INSERT INTO quota_ledger (provider_key, window_date, requests_used, tokens_or_neurons_used)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(provider_key, window_date) DO UPDATE SET
         requests_used = quota_ledger.requests_used + excluded.requests_used,
         tokens_or_neurons_used = quota_ledger.tokens_or_neurons_used + excluded.tokens_or_neurons_used`,
    )
    .bind(
      providerKey,
      windowDate,
      Math.max(0, Math.round(requestsDelta)),
      Math.max(0, Math.round(tokensOrNeuronsDelta)),
    )
    .run();
}

export async function getProviderUsage(
  db: D1Database,
  providerKey: string,
  now: Date = new Date(),
): Promise<ProviderQuotaUsage> {
  const windowDate = getWindowDateForProvider(providerKey, now);
  const row = await db
    .prepare(
      `SELECT requests_used, tokens_or_neurons_used
       FROM quota_ledger
       WHERE provider_key = ?1 AND window_date = ?2`,
    )
    .bind(providerKey, windowDate)
    .first<{ requests_used: number; tokens_or_neurons_used: number }>();

  return {
    providerKey,
    windowDate,
    resetTimezone: getResetLabel(providerKey),
    requestsUsed: Number(row?.requests_used ?? 0),
    tokensOrNeuronsUsed: Number(row?.tokens_or_neurons_used ?? 0),
  };
}

export async function canUseHelium(
  db: D1Database,
  heliumCap: number,
  now: Date = new Date(),
): Promise<{ allowed: boolean; used: number; remaining: number; cap: number; windowDate: string }> {
  const usage = await getProviderUsage(db, 'gemini_helium', now);
  const remaining = Math.max(0, heliumCap - usage.requestsUsed);
  return {
    allowed: usage.requestsUsed < heliumCap,
    used: usage.requestsUsed,
    remaining,
    cap: heliumCap,
    windowDate: usage.windowDate,
  };
}

export async function canUseWorkersAi(
  db: D1Database,
  estimatedNeurons: number,
  now: Date = new Date(),
): Promise<{ allowed: boolean; used: number; remaining: number; cap: number }> {
  const usage = await getProviderUsage(db, 'workers_ai_neurons', now);
  const remaining = Math.max(0, WORKERS_AI_NEURON_SAFETY_CAP - usage.tokensOrNeuronsUsed);
  return {
    allowed: usage.tokensOrNeuronsUsed + estimatedNeurons <= WORKERS_AI_NEURON_SAFETY_CAP,
    used: usage.tokensOrNeuronsUsed,
    remaining,
    cap: WORKERS_AI_NEURON_SAFETY_CAP,
  };
}

const TRACKED_PROVIDER_KEYS = [
  'ai_studio_flash_lite',
  'ai_studio_gemma',
  'ai_studio_decisions',
  'gemini_helium',
  'workers_ai_neurons',
  'openrouter_free',
  'groq_free',
] as const;

export async function getQuotaSnapshot(
  db: D1Database,
  heliumCap: number,
  now: Date = new Date(),
): Promise<QuotaSnapshot> {
  const providers: ProviderQuotaUsage[] = [];
  for (const key of TRACKED_PROVIDER_KEYS) {
    providers.push(await getProviderUsage(db, key, now));
  }

  const helium = providers.find((p) => p.providerKey === 'gemini_helium')!;
  const workersAi = providers.find((p) => p.providerKey === 'workers_ai_neurons')!;

  return {
    generatedAt: now.toISOString(),
    heliumCap,
    heliumUsed: helium.requestsUsed,
    heliumRemaining: Math.max(0, heliumCap - helium.requestsUsed),
    heliumWindowDate: helium.windowDate,
    workersAiNeuronsCap: WORKERS_AI_NEURON_SAFETY_CAP,
    workersAiNeuronsUsed: workersAi.tokensOrNeuronsUsed,
    workersAiNeuronsRemaining: Math.max(0, WORKERS_AI_NEURON_SAFETY_CAP - workersAi.tokensOrNeuronsUsed),
    workersAiWindowDate: workersAi.windowDate,
    providers,
  };
}
