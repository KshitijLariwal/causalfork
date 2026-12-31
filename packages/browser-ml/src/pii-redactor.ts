export interface RedactionSummary {
  redactedText: string;
  redactionCount: number;
  categories: string[];
  engine: 'deterministic' | 'rampart_onnx';
}

export interface RampartRedactorAdapter {
  redact(text: string): Promise<{ text: string; count?: number; categories?: string[] }>;
}

interface RedactionRule {
  category: string;
  placeholder: string;
  pattern: RegExp;
}

// Ordered from most-specific credentials to generic contact/card formats.
const REDACTION_RULES: readonly RedactionRule[] = [
  {
    category: 'bearer_header',
    placeholder: '[REDACTED_AUTH_HEADER]',
    pattern: /\b(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi,
  },
  {
    category: 'api_key_google',
    placeholder: '[REDACTED_API_KEY]',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    category: 'api_key_openrouter',
    placeholder: '[REDACTED_API_KEY]',
    pattern: /\bsk-or-v1-[0-9a-f]{32,}\b/gi,
  },
  {
    category: 'api_key_openai',
    placeholder: '[REDACTED_API_KEY]',
    pattern: /\bsk-(?:proj-)?[0-9A-Za-z_-]{24,}\b/g,
  },
  {
    category: 'api_key_groq',
    placeholder: '[REDACTED_API_KEY]',
    pattern: /\bgsk_[0-9A-Za-z]{32,}\b/g,
  },
  {
    category: 'api_key_github',
    placeholder: '[REDACTED_TOKEN]',
    pattern: /\bgh[pousr]_[0-9A-Za-z]{32,}\b/g,
  },
  {
    category: 'bearer_token',
    placeholder: '[REDACTED_BEARER_TOKEN]',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi,
  },
  {
    category: 'email',
    placeholder: '[REDACTED_EMAIL]',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    category: 'ssn',
    placeholder: '[REDACTED_SSN]',
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
  },
  {
    category: 'credit_card',
    placeholder: '[REDACTED_CARD]',
    pattern: /\b(?:\d{4}[ -]?){3}\d{4}\b/g,
  },
  {
    category: 'phone',
    placeholder: '[REDACTED_PHONE]',
    pattern: /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\w)/g,
  },
];

/**
 * Zero-latency deterministic client-side PII scrubber. Always executes before
 * any cloud API egress even when the optional 14.7 MB Rampart ONNX model has not loaded.
 */
export function redactPiiDeterministic(input: string): RedactionSummary {
  let text = input;
  let redactionCount = 0;
  const matchedCategories = new Set<string>();

  for (const rule of REDACTION_RULES) {
    rule.pattern.lastIndex = 0;
    text = text.replace(rule.pattern, () => {
      redactionCount += 1;
      matchedCategories.add(rule.category);
      return rule.placeholder;
    });
  }

  return {
    redactedText: text,
    redactionCount,
    categories: [...matchedCategories],
    engine: 'deterministic',
  };
}

let cachedRampartPromise: Promise<RampartRedactorAdapter | null> | null = null;

/**
 * Lazily attempts to load an optional @nationaldesignstudio/rampart ONNX adapter.
 * Falls back cleanly to null without blocking or throwing when not installed/cached.
 */
export async function loadOptionalRampartAdapter(): Promise<RampartRedactorAdapter | null> {
  if (!cachedRampartPromise) {
    cachedRampartPromise = (async () => {
      try {
        const modName = '@nationaldesignstudio/rampart';
        const mod = (await import(/* @vite-ignore */ modName)) as {
          createRedactor?: () => Promise<RampartRedactorAdapter>;
        };
        if (typeof mod.createRedactor === 'function') {
          return await mod.createRedactor();
        }
        return null;
      } catch {
        return null;
      }
    })();
  }
  return cachedRampartPromise;
}

/**
 * Runs deterministic scrubbing first, then optionally refines with the lazy Rampart
 * ONNX redactor if available.
 */
export async function redactPiiClientSide(
  input: string,
  options: { useRampart?: boolean } = {},
): Promise<RedactionSummary> {
  const base = redactPiiDeterministic(input);
  if (!options.useRampart) {
    return base;
  }
  const rampart = await loadOptionalRampartAdapter();
  if (!rampart) {
    return base;
  }
  try {
    const refined = await rampart.redact(base.redactedText);
    const categories = new Set([...base.categories, ...(refined.categories ?? [])]);
    return {
      redactedText: refined.text,
      redactionCount: base.redactionCount + (refined.count ?? 0),
      categories: [...categories],
      engine: 'rampart_onnx',
    };
  } catch {
    return base;
  }
}
