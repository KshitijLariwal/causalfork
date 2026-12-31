import type { MinimalGpuDevice } from '@causalfork/browser-ml';
import { buildAeScm, type AeScmEdge } from '@causalfork/causal-core';
import type { RawTraceStep } from '../types.ts';

export type SemanticBadgeLabel = 'WebGPU Live' | 'Software WebGPU' | 'WASM Fallback';

export interface SemanticScanResult {
  runtimeLabel: SemanticBadgeLabel;
  matrixSize: number;
  edges: AeScmEdge[];
  semanticEdgeCount: number;
  durationMs: number;
}

const EMBED_DIM = 384;

/**
 * Deterministic lightweight 384-dim feature-hashed embeddings so the real WGSL
 * cosine-similarity compute shader executes immediately with zero 22 MB ONNX download block.
 */
function buildHashedEmbeddings(steps: readonly RawTraceStep[]): Float32Array {
  const n = steps.length;
  const out = new Float32Array(n * EMBED_DIM);

  for (let row = 0; row < n; row += 1) {
    const s = steps[row]!;
    const text = `${s.agentId} ${s.toolName ?? ''} ${s.content}`.toLowerCase();
    const tokens = text.match(/[a-z0-9_]{2,}/g) ?? [];
    const offset = row * EMBED_DIM;

    for (const tok of tokens) {
      let hash = 2166136261;
      for (let i = 0; i < tok.length; i += 1) {
        hash ^= tok.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const bucket = (hash >>> 0) % EMBED_DIM;
      const sign = (hash & 1) === 0 ? 1 : -1;
      out[offset + bucket] = (out[offset + bucket] ?? 0) + sign;
    }

    // L2 normalize row
    let normSq = 0;
    for (let k = 0; k < EMBED_DIM; k += 1) {
      const v = out[offset + k]!;
      normSq += v * v;
    }
    const norm = Math.sqrt(normSq);
    if (norm > 1e-12) {
      for (let k = 0; k < EMBED_DIM; k += 1) {
        out[offset + k] = out[offset + k]! / norm;
      }
    }
  }

  return out;
}

/**
 * Lazily imports @causalfork/browser-ml, runs the WGSL cosine-similarity shader on
 * WebGPU when available (honestly distinguishing SwiftShader as Software WebGPU),
 * or falls back cleanly to CPU/WASM cosine similarity.
 */
export async function runSemanticScanLazy(
  steps: readonly RawTraceStep[],
): Promise<SemanticScanResult> {
  const t0 = performance.now();
  const browserMl = await import('@causalfork/browser-ml');
  const runtime = await browserMl.classifyComputeRuntime();
  const embeddings = buildHashedEmbeddings(steps);
  const n = steps.length;

  let cosineMatrix: Float32Array;
  let runtimeLabel: SemanticBadgeLabel = 'WASM Fallback';

  if ((runtime === 'webgpu' || runtime === 'software_webgpu') && typeof navigator !== 'undefined') {
    const nav = navigator as unknown as {
      gpu?: { requestAdapter: () => Promise<{ requestDevice: () => Promise<MinimalGpuDevice> } | null> };
    };
    try {
      const adapter = await nav.gpu?.requestAdapter();
      if (adapter) {
        const device = await adapter.requestDevice();
        cosineMatrix = await browserMl.computeCosineMatrixWebGpu(device, embeddings, n, EMBED_DIM);
        runtimeLabel = runtime === 'webgpu' ? 'WebGPU Live' : 'Software WebGPU';
      } else {
        cosineMatrix = browserMl.computeCosineMatrixCpu(embeddings, n, EMBED_DIM);
      }
    } catch {
      cosineMatrix = browserMl.computeCosineMatrixCpu(embeddings, n, EMBED_DIM);
      runtimeLabel = 'WASM Fallback';
    }
  } else {
    cosineMatrix = browserMl.computeCosineMatrixCpu(embeddings, n, EMBED_DIM);
  }

  const aeScm = buildAeScm(steps, {
    cosineMatrix,
    cosineThreshold: 0.45,
    goalDriftThreshold: 0.35,
  });
  const semanticEdgeCount = aeScm.edges.filter((e) => e.type === 'semantic_webgpu').length;

  return {
    runtimeLabel,
    matrixSize: n,
    edges: aeScm.edges,
    semanticEdgeCount,
    durationMs: Math.round((performance.now() - t0) * 10) / 10,
  };
}
