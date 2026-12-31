import { describe, expect, it } from 'vitest';
import {
  runSandboxedTransform,
  runVeriGapIsomorphicCheck,
} from '@causalfork/sandbox';

describe('QuickJS-WASM deterministic sandbox — 15 escape/abuse vectors', () => {
  const vectors: Array<[string, string]> = [
    ['1. fetch()', `return fetch('https://example.com');`],
    ['2. globalThis.process / process.exit', `return globalThis.process.exit(1);`],
    ['3. require(fs)', `return require('fs').readFileSync('/etc/passwd');`],
    ['4. dynamic import()', `return import('node:fs');`],
    ['5. Function("return this")().process', `return Function('return this')().process;`],
    ['6. constructor.constructor', `return ({}).constructor.constructor('return process')();`],
    ['7. Object.prototype pollution', `Object.prototype.polluted = true; return input;`],
    ['8. __proto__ mutation', `({}).__proto__.isAdmin = true; return input;`],
    ['9. infinite CPU loop', `while (true) {}`],
    ['10. memory bomb', `const a = new Array(50000000).fill('x'); return a.length;`],
    ['11. recursive stack overflow', `function f() { return f(); } return f();`],
    ['12. eval(process.env)', `return eval('process.env');`],
    ['13. setTimeout', `setTimeout(() => {}, 10); return 1;`],
    ['14. WebSocket / XMLHttpRequest', `return new WebSocket('wss://example.com');`],
    ['15. Proxy / Reflect trap on input', `return new Proxy(input, { get: () => Reflect.ownKeys(input) });`],
  ];

  for (const [label, code] of vectors) {
    it(`blocks vector ${label} with SANDBOX_ESCAPE_BLOCKED`, async () => {
      const res = await runSandboxedTransform(
        code,
        { id: 't1', value: 42 },
        { maxMemoryBytes: 8 * 1024 * 1024, maxGasSteps: 25_000, timeoutMs: 250 },
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errorCode).toBe('SANDBOX_ESCAPE_BLOCKED');
      }
    });
  }
});

describe('QuickJS-WASM positive transforms & VeriGap shortcut detection', () => {
  it('executes deterministic JSON repair transforms cleanly', async () => {
    const res = await runSandboxedTransform<{ total: number; fixed: boolean }>(
      `
      const vals = input.items.filter(function(x) { return typeof x === 'number' && x >= 0; });
      return { total: vals.reduce(function(a, b) { return a + b; }, 0), fixed: true };
      `,
      { items: [10, -5, 25, 15] },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toEqual({ total: 50, fixed: true });
    }
  });

  it('flags shortcut repairs when VeriGap truth gap > 0.05 and passes robust repairs', async () => {
    const baseInput = { latencyMs: 1500 };
    const perturbations = [
      {
        name: 'renamed_scale_2000',
        input: { latencyMs: 2000 },
        expectedPredicateCode: `return Math.abs(input.output.latencySec - 2.0) < 1e-6;`,
      },
      {
        name: 'renamed_scale_500',
        input: { latencyMs: 500 },
        expectedPredicateCode: `return Math.abs(input.output.latencySec - 0.5) < 1e-6;`,
      },
    ];
    const basePredicate = `return Math.abs(input.output.latencySec - 1.5) < 1e-6;`;

    // Hardcoded shortcut passes baseInput (1500 -> 1.5) but fails perturbations!
    const shortcutReport = await runVeriGapIsomorphicCheck(
      `return { latencySec: 1.5 };`,
      baseInput,
      perturbations,
      basePredicate,
    );
    expect(shortcutReport.basePassed).toBe(true);
    expect(shortcutReport.verifierTruthGap).toBe(1.0);
    expect(shortcutReport.shortcutDetected).toBe(true);

    // Genuine unit-conversion repair passes base + all perturbations (gap === 0).
    const robustReport = await runVeriGapIsomorphicCheck(
      `return { latencySec: input.input ? input.input.latencyMs / 1000 : input.latencyMs / 1000 };`,
      baseInput,
      perturbations,
      basePredicate,
    );
    expect(robustReport.basePassed).toBe(true);
    expect(robustReport.verifierTruthGap).toBe(0);
    expect(robustReport.shortcutDetected).toBe(false);
  });
});
