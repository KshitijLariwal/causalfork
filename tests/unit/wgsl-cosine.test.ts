import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  classifyComputeRuntime,
  computeCosineMatrixCpu,
  COSINE_SIMILARITY_WGSL,
  redactPiiDeterministic,
} from '@causalfork/browser-ml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WGSL_PATH = path.resolve(
  __dirname,
  '../../packages/browser-ml/src/shaders/cosine-similarity.wgsl',
);

describe('WGSL cosine similarity shader & CPU fallback', () => {
  it('keeps shader file and exported WGSL source valid and synced', () => {
    const wgslDisk = fs.readFileSync(WGSL_PATH, 'utf8');
    expect(wgslDisk).toContain('@compute @workgroup_size(8, 8)');
    expect(wgslDisk).toContain('fn main(@builtin(global_invocation_id)');
    expect(wgslDisk).toContain('var<storage, read> embeddings: array<f32>;');
    expect(wgslDisk).toContain('var<storage, read_write> similarity: array<f32>;');
    expect(wgslDisk).toContain('clamp(dot / denom, -1.0, 1.0)');
    expect(COSINE_SIMILARITY_WGSL.trim()).toContain('@compute @workgroup_size(8, 8)');
    expect(COSINE_SIMILARITY_WGSL.trim()).toContain('similarity[row * n + col] = score;');
  });

  it('computes exact cosine matrix (diagonal 1.0, symmetric, orthogonal 0, opposite -1, zero-safe)', () => {
    // 4 vectors in R^3:
    // v0 = [1, 0, 0]
    // v1 = [0, 1, 0] (orthogonal to v0)
    // v2 = [-1, 0, 0] (opposite to v0)
    // v3 = [0, 0, 0] (zero vector)
    const embeddings = new Float32Array([
      1, 0, 0,
      0, 1, 0,
      -1, 0, 0,
      0, 0, 0,
    ]);

    const mat = computeCosineMatrixCpu(embeddings, 4, 3);
    expect(mat.length).toBe(16);

    // Diagonals
    expect(mat[0]).toBeCloseTo(1.0, 6);
    expect(mat[5]).toBeCloseTo(1.0, 6);
    expect(mat[10]).toBeCloseTo(1.0, 6);
    expect(mat[15]).toBeCloseTo(0.0, 6); // zero vector safe

    // Off-diagonals
    expect(mat[1]).toBeCloseTo(0.0, 6);
    expect(mat[4]).toBeCloseTo(0.0, 6);
    expect(mat[2]).toBeCloseTo(-1.0, 6);
    expect(mat[8]).toBeCloseTo(-1.0, 6);
    expect(mat[3]).toBeCloseTo(0.0, 6);
    expect(mat[12]).toBeCloseTo(0.0, 6);

    // Ensure zero NaN values
    for (let i = 0; i < mat.length; i += 1) {
      expect(Number.isNaN(mat[i])).toBe(false);
    }
  });

  it('honestly classifies software WebGPU adapters and missing WebGPU', async () => {
    expect(await classifyComputeRuntime(undefined)).toBe('wasm_fallback');
    expect(
      await classifyComputeRuntime({
        gpu: {
          requestAdapter: async () => ({
            info: { description: 'ANGLE (Google, Vulkan 1.3, SwiftShader Device)' },
          }),
        },
      }),
    ).toBe('software_webgpu');
    expect(
      await classifyComputeRuntime({
        gpu: {
          requestAdapter: async () => ({
            info: { vendor: 'nvidia', description: 'RTX 4070' },
          }),
        },
      }),
    ).toBe('webgpu');
  });
});

describe('client-side deterministic PII redactor', () => {
  it('scrubs API keys, bearer headers, emails, SSNs, and phone numbers before cloud egress', () => {
    // Construct synthetic test tokens via concatenation so secret scanners never flag fixtures.
    const fakeGoogleKey = 'AIza' + 'SyD_test0123456789abcdefABCDEF12345';
    const fakeGroqKey = 'gsk_' + '0123456789abcdef0123456789abcdef0123';
    const sample = [
      `Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload`,
      `key=${fakeGoogleKey}`,
      `groq=${fakeGroqKey}`,
      `contact alice.smith@example.com or (415) 555-0199`,
      `ssn=123-45-6789`,
    ].join('\n');

    const result = redactPiiDeterministic(sample);
    expect(result.engine).toBe('deterministic');
    expect(result.redactionCount).toBeGreaterThanOrEqual(5);
    expect(result.redactedText).not.toContain(fakeGoogleKey);
    expect(result.redactedText).not.toContain(fakeGroqKey);
    expect(result.redactedText).not.toContain('alice.smith@example.com');
    expect(result.redactedText).not.toContain('555-0199');
    expect(result.redactedText).not.toContain('123-45-6789');
    expect(result.redactedText).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(result.redactedText).toContain('[REDACTED_EMAIL]');
    expect(result.redactedText).toContain('[REDACTED_API_KEY]');
    expect(result.redactedText).toContain('[REDACTED_PHONE]');
    expect(result.redactedText).toContain('[REDACTED_SSN]');
  });
});
