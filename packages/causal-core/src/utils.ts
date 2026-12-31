import type { z } from 'zod';
import type { SchemaDriftStatus } from './schemas.ts';

/**
 * Computes lowercase hex SHA-256 using Web Crypto (works in Workers and Node 22+).
 */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i += 1) {
    hex += (arr[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Defensively strips markdown code fences (```json ... ``` or ``` ... ```)
 * around LLM JSON outputs before parsing.
 */
export function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json|JSON)?\s*\r?\n?([\s\S]*?)\r?\n?```$/.exec(trimmed);
  if (fenced && fenced[1] !== undefined) {
    return fenced[1].trim();
  }
  return trimmed
    .replace(/^```(?:json|JSON)?\s*/, '')
    .replace(/\s*```$/, '')
    .trim();
}

/**
 * Strips markdown fences, parses JSON, and validates strictly against a Zod schema.
 */
export function parseStrictJson<T>(raw: string, schema: z.ZodType<T>): T {
  const cleaned = stripCodeFences(raw);
  const parsed: unknown = JSON.parse(cleaned);
  return schema.parse(parsed);
}

/**
 * Canonical JSON stringifier with sorted keys so hashes are deterministic
 * across property insertion orders.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const pairs = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`);
  return `{${pairs.join(',')}}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Compares a JSON-Schema-like expected object shape (`properties`, `required`, `type`)
 * against an actual runtime payload and returns a coarse drift tag.
 */
export function detectSchemaDrift(
  expectedSchema: Record<string, unknown> | undefined,
  actualPayload: unknown,
): SchemaDriftStatus {
  if (!expectedSchema || !isPlainRecord(expectedSchema)) {
    return 'unknown';
  }
  const properties = isPlainRecord(expectedSchema.properties)
    ? expectedSchema.properties
    : undefined;
  if (!properties) {
    return 'unknown';
  }
  if (!isPlainRecord(actualPayload)) {
    return 'drift_breaking';
  }

  const required = Array.isArray(expectedSchema.required)
    ? expectedSchema.required.filter((k): k is string => typeof k === 'string')
    : [];

  for (const reqKey of required) {
    if (!(reqKey in actualPayload) || actualPayload[reqKey] === undefined) {
      return 'drift_breaking';
    }
  }

  let hasExtraKeys = false;
  for (const [key, val] of Object.entries(actualPayload)) {
    if (!(key in properties)) {
      hasExtraKeys = true;
      continue;
    }
    const propDef = properties[key];
    if (!isPlainRecord(propDef) || typeof propDef.type !== 'string') {
      continue;
    }
    const expectedType = propDef.type;
    const typeMatches =
      (expectedType === 'string' && typeof val === 'string') ||
      (expectedType === 'number' && typeof val === 'number' && Number.isFinite(val)) ||
      (expectedType === 'integer' && typeof val === 'number' && Number.isInteger(val)) ||
      (expectedType === 'boolean' && typeof val === 'boolean') ||
      (expectedType === 'array' && Array.isArray(val)) ||
      (expectedType === 'object' && isPlainRecord(val)) ||
      (expectedType === 'null' && val === null);
    if (!typeMatches) {
      return 'drift_breaking';
    }
  }

  return hasExtraKeys ? 'drift_extra_keys' : 'ok';
}
