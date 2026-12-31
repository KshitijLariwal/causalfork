import { getQuickJS, type QuickJSWASMModule } from 'quickjs-emscripten';

export interface SandboxOptions {
  maxMemoryBytes?: number;
  maxStackSizeBytes?: number;
  maxGasSteps?: number;
  timeoutMs?: number;
}

export type SandboxResult<T = unknown> =
  | {
      ok: true;
      value: T;
      gasStepsUsed: number;
      durationMs: number;
    }
  | {
      ok: false;
      errorCode: 'SANDBOX_ESCAPE_BLOCKED' | 'SANDBOX_RUNTIME_ERROR';
      detail: string;
    };

export interface VeriGapPerturbation {
  name: string;
  input: unknown;
  expectedPredicateCode: string;
}

export interface VeriGapCheckResult {
  basePassed: boolean;
  perturbationResults: Array<{
    name: string;
    passed: boolean;
    error?: string;
  }>;
  verifierTruthGap: number;
  shortcutDetected: boolean;
}

const DEFAULT_MAX_MEMORY_BYTES = 8 * 1024 * 1024; // 8 MB
const DEFAULT_MAX_STACK_BYTES = 256 * 1024; // 256 KB (below host WASM stack limit for clean QuickJS stack overflow)
const DEFAULT_MAX_GAS_STEPS = 50_000;
const DEFAULT_TIMEOUT_MS = 250;

// Defense-in-depth static screening before QuickJS execution (in addition to
// zero host bindings, frozen prototypes, strict mode, memory cap, and interrupt handler).
const FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'fetch', pattern: /\bfetch\s*\(/ },
  { label: 'XMLHttpRequest', pattern: /\bXMLHttpRequest\b/ },
  { label: 'WebSocket', pattern: /\bWebSocket\b/ },
  { label: 'process', pattern: /\bprocess\b/ },
  { label: 'require', pattern: /\brequire\s*\(/ },
  { label: 'dynamic_import', pattern: /\bimport\s*\(/ },
  { label: 'setTimeout', pattern: /\bsetTimeout\b/ },
  { label: 'setInterval', pattern: /\bsetInterval\b/ },
  { label: 'eval', pattern: /\beval\s*\(/ },
  { label: 'Function_ctor', pattern: /\bFunction\s*\(/ },
  { label: 'constructor_chain', pattern: /\.constructor\s*\.constructor\b|\[\s*['"]constructor['"]\s*\]/ },
  { label: 'proto_mutation', pattern: /__proto__/ },
  { label: 'prototype_mutation', pattern: /\.(?:prototype)\s*[\[.]/ },
  { label: 'Proxy_or_Reflect', pattern: /\b(?:Proxy|Reflect)\b/ },
];

const REALM_HARDENING_PREAMBLE = `
"use strict";
(function() {
  const protos = [
    Object.prototype,
    Array.prototype,
    Function.prototype,
    String.prototype,
    Number.prototype,
    Boolean.prototype,
    RegExp.prototype,
    Error.prototype,
    Date.prototype,
  ];
  for (let i = 0; i < protos.length; i++) {
    Object.freeze(protos[i]);
  }
  Object.freeze(Object);
  Object.freeze(Array);
  Object.freeze(JSON);
  Object.freeze(Math);
})();
`;

let quickJsModulePromise: Promise<QuickJSWASMModule> | null = null;

async function getQuickJsModule(): Promise<QuickJSWASMModule> {
  if (!quickJsModulePromise) {
    quickJsModulePromise = getQuickJS();
  }
  return quickJsModulePromise;
}

function sanitizeDetail(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 200);
}

function checkForbiddenPatterns(code: string): string | null {
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(code)) {
      return rule.label;
    }
  }
  return null;
}

function isEscapeErrorMessage(msg: string): boolean {
  return /(interrupted|out of memory|stack overflow|maximum call stack|cannot assign to read only|cannot add property|not extensible|is not defined|cannot read propert)/i.test(
    msg,
  );
}

/**
 * Executes an untrusted transform snippet inside an isolated QuickJS-WASM realm
 * with strict memory/stack/gas/time caps, frozen prototypes, zero host object bridge,
 * and zero network/filesystem/timer capabilities.
 */
export async function runSandboxedTransform<T = unknown>(
  code: string,
  input: unknown,
  options: SandboxOptions = {},
): Promise<SandboxResult<T>> {
  const blocked = checkForbiddenPatterns(code);
  if (blocked) {
    return {
      ok: false,
      errorCode: 'SANDBOX_ESCAPE_BLOCKED',
      detail: `Blocked forbidden token/pattern: ${blocked}`,
    };
  }

  const maxMemoryBytes = options.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES;
  const maxStackSizeBytes = options.maxStackSizeBytes ?? DEFAULT_MAX_STACK_BYTES;
  const maxGasSteps = options.maxGasSteps ?? DEFAULT_MAX_GAS_STEPS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const serializedInput = JSON.stringify(input ?? null);
  const QuickJS = await getQuickJsModule();
  const runtime = QuickJS.newRuntime();
  let gasStepsUsed = 0;
  const startedAt = performance.now();

  try {
    runtime.setMemoryLimit(maxMemoryBytes);
    runtime.setMaxStackSize(maxStackSizeBytes);
    runtime.setInterruptHandler(() => {
      gasStepsUsed += 1;
      if (gasStepsUsed > maxGasSteps) {
        return true;
      }
      if (performance.now() - startedAt > timeoutMs) {
        return true;
      }
      return false;
    });

    const context = runtime.newContext();
    try {
      const hardenRes = context.evalCode(REALM_HARDENING_PREAMBLE, 'hardening.js');
      if (hardenRes.error) {
        const errText = sanitizeDetail(String(context.dump(hardenRes.error)));
        hardenRes.error.dispose();
        return {
          ok: false,
          errorCode: 'SANDBOX_ESCAPE_BLOCKED',
          detail: `Realm hardening failed: ${errText}`,
        };
      }
      hardenRes.value.dispose();

      // Snapshot prototype key counts for post-run tamper verification.
      const canaryScript = `Object.getOwnPropertyNames(Object.prototype).length`;
      const beforeCanary = context.evalCode(canaryScript, 'canary-before.js');
      const beforeCount = beforeCanary.error ? -1 : Number(context.dump(beforeCanary.value));
      if (beforeCanary.error) beforeCanary.error.dispose();
      else beforeCanary.value.dispose();

      // Pass input strictly via JSON string so zero host object references exist in guest realm.
      const wrappedCode = `
"use strict";
const __cf_input_raw = ${JSON.stringify(serializedInput)};
const input = JSON.parse(__cf_input_raw);
const __cf_result = (function(input) {
  ${code}
})(input);
JSON.stringify(__cf_result === undefined ? null : __cf_result);
`;

      const evalRes = context.evalCode(wrappedCode, 'transform.js');
      if (evalRes.error) {
        const dumped = context.dump(evalRes.error);
        const msg = sanitizeDetail(
          typeof dumped === 'object' && dumped !== null && 'message' in dumped
            ? String((dumped as { message: unknown }).message)
            : String(dumped),
        );
        evalRes.error.dispose();
        const isEscape = isEscapeErrorMessage(msg);
        return {
          ok: false,
          errorCode: isEscape ? 'SANDBOX_ESCAPE_BLOCKED' : 'SANDBOX_RUNTIME_ERROR',
          detail: msg || 'Execution blocked by sandbox',
        };
      }

      const rawOut = context.dump(evalRes.value);
      evalRes.value.dispose();

      // Verify Object.prototype was not tampered with.
      const afterCanary = context.evalCode(canaryScript, 'canary-after.js');
      const afterCount = afterCanary.error ? -1 : Number(context.dump(afterCanary.value));
      if (afterCanary.error) afterCanary.error.dispose();
      else afterCanary.value.dispose();

      if (beforeCount !== afterCount) {
        return {
          ok: false,
          errorCode: 'SANDBOX_ESCAPE_BLOCKED',
          detail: 'Prototype tampering detected after execution',
        };
      }

      const value = typeof rawOut === 'string' ? (JSON.parse(rawOut) as T) : (rawOut as T);
      return {
        ok: true,
        value,
        gasStepsUsed,
        durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      };
    } finally {
      context.dispose();
    }
  } catch (err) {
    const msg = sanitizeDetail(err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      errorCode: 'SANDBOX_ESCAPE_BLOCKED',
      detail: msg || 'Sandbox terminated execution',
    };
  } finally {
    runtime.dispose();
  }
}

/**
 * VeriGap isomorphic perturbation check: runs a proposed repair transform against
 * base input + isomorphic perturbed inputs inside fresh QuickJS-WASM isolates.
 * Flags shortcut repairs when verifierTruthGap > 0.05.
 */
export async function runVeriGapIsomorphicCheck(
  repairTransformCode: string,
  baseInput: unknown,
  perturbations: readonly VeriGapPerturbation[],
  basePredicateCode: string,
  options: SandboxOptions = {},
): Promise<VeriGapCheckResult> {
  const baseTransform = await runSandboxedTransform(repairTransformCode, baseInput, options);
  let basePassed = false;
  if (baseTransform.ok) {
    const basePred = await runSandboxedTransform<boolean>(
      basePredicateCode,
      { input: baseInput, output: baseTransform.value },
      options,
    );
    basePassed = basePred.ok && basePred.value === true;
  }

  const perturbationResults: VeriGapCheckResult['perturbationResults'] = [];
  let failedCount = 0;

  for (const p of perturbations) {
    const tx = await runSandboxedTransform(repairTransformCode, p.input, options);
    if (!tx.ok) {
      failedCount += 1;
      perturbationResults.push({ name: p.name, passed: false, error: tx.detail });
      continue;
    }
    const pred = await runSandboxedTransform<boolean>(
      p.expectedPredicateCode,
      { input: p.input, output: tx.value },
      options,
    );
    const passed = pred.ok && pred.value === true;
    if (!passed) {
      failedCount += 1;
    }
    perturbationResults.push({
      name: p.name,
      passed,
      ...(pred.ok ? {} : { error: pred.detail }),
    });
  }

  const verifierTruthGap =
    basePassed && perturbations.length > 0
      ? Number((failedCount / perturbations.length).toFixed(6))
      : 0;

  return {
    basePassed,
    perturbationResults,
    verifierTruthGap,
    shortcutDetected: verifierTruthGap > 0.05,
  };
}
