const MAX_TIMESTAMP_SKEW_SECONDS = 300;

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Constant-time string comparison over UTF-8 bytes to prevent HMAC timing side-channels.
 */
export function constantTimeEqualHex(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a.toLowerCase());
  const bb = enc.encode(b.toLowerCase());
  if (ab.length !== bb.length || ab.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

export async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toHex(sig);
}

export type HmacVerificationResult =
  | { ok: true }
  | { ok: false; reason: 'missing_headers' | 'invalid_timestamp' | 'timestamp_skew' | 'invalid_signature' | 'missing_secret' };

export async function verifyWebhookHmac(
  secret: string | undefined,
  timestampHeader: string | null,
  signatureHeader: string | null,
  rawBody: string,
  nowEpochSeconds: number = Math.floor(Date.now() / 1000),
): Promise<HmacVerificationResult> {
  if (!secret) {
    return { ok: false, reason: 'missing_secret' };
  }
  if (!timestampHeader || !signatureHeader) {
    return { ok: false, reason: 'missing_headers' };
  }
  if (!/^\d+$/.test(timestampHeader.trim())) {
    return { ok: false, reason: 'invalid_timestamp' };
  }

  const ts = Number(timestampHeader.trim());
  if (!Number.isSafeInteger(ts)) {
    return { ok: false, reason: 'invalid_timestamp' };
  }
  if (Math.abs(nowEpochSeconds - ts) > MAX_TIMESTAMP_SKEW_SECONDS) {
    return { ok: false, reason: 'timestamp_skew' };
  }

  const normalizedSig = signatureHeader.trim().replace(/^sha256=/i, '');
  const expected = await computeHmacSha256Hex(secret, `${timestampHeader.trim()}.${rawBody}`);
  if (!constantTimeEqualHex(expected, normalizedSig)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  return { ok: true };
}
