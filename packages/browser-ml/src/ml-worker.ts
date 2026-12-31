import {
  classifyComputeRuntime,
  computeCosineMatrixCpu,
  computeCosineMatrixWebGpu,
  type ComputeRuntimeKind,
  type MinimalGpuDevice,
} from './cosine.ts';
import { redactPiiClientSide } from './pii-redactor.ts';
import type {
  MlWorkerRequest,
  MlWorkerResponse,
  ProvenanceBadge,
} from './worker-protocol.ts';

// Compact 384-dim quantized model default (avoids heavy 304 MB models on initial load).
export const DEFAULT_EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';

type FeatureExtractionPipeline = (
  inputs: string[],
  options?: { pooling?: 'mean'; normalize?: boolean },
) => Promise<{ data: Float32Array; dims: number[] }>;

let cachedPipeline: { modelId: string; device: 'webgpu' | 'wasm'; fn: FeatureExtractionPipeline } | null = null;

function runtimeToProvenance(runtime: ComputeRuntimeKind): ProvenanceBadge {
  return runtime === 'webgpu' ? 'WebGPU Live' : 'WASM Fallback';
}

async function getEmbeddingPipeline(
  modelId: string,
  preferredDevice: 'webgpu' | 'wasm',
): Promise<{ fn: FeatureExtractionPipeline; device: 'webgpu' | 'wasm' }> {
  if (cachedPipeline && cachedPipeline.modelId === modelId) {
    return { fn: cachedPipeline.fn, device: cachedPipeline.device };
  }

  const transformersName = '@huggingface/transformers';
  const transformers = (await import(/* @vite-ignore */ transformersName)) as {
    pipeline: (
      task: 'feature-extraction',
      model: string,
      options?: { device?: 'webgpu' | 'wasm'; dtype?: string },
    ) => Promise<FeatureExtractionPipeline>;
  };

  try {
    const fn = await transformers.pipeline('feature-extraction', modelId, {
      device: preferredDevice,
      dtype: 'q8',
    });
    cachedPipeline = { modelId, device: preferredDevice, fn };
    return { fn, device: preferredDevice };
  } catch {
    const fn = await transformers.pipeline('feature-extraction', modelId, {
      device: 'wasm',
      dtype: 'q8',
    });
    cachedPipeline = { modelId, device: 'wasm', fn };
    return { fn, device: 'wasm' };
  }
}

async function computeCosineBestAvailable(
  embeddings: Float32Array,
  n: number,
  d: number,
  runtime: ComputeRuntimeKind,
): Promise<{ matrix: Float32Array; usedRuntime: ComputeRuntimeKind }> {
  if (runtime === 'webgpu' || runtime === 'software_webgpu') {
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { gpu?: { requestAdapter: () => Promise<{ requestDevice: () => Promise<MinimalGpuDevice> } | null> } }) : undefined;
    if (nav?.gpu) {
      try {
        const adapter = await nav.gpu.requestAdapter();
        if (adapter) {
          const device = await adapter.requestDevice();
          const matrix = await computeCosineMatrixWebGpu(device, embeddings, n, d);
          return { matrix, usedRuntime: runtime };
        }
      } catch {
        // Fall through cleanly to CPU/WASM reference implementation.
      }
    }
  }
  return { matrix: computeCosineMatrixCpu(embeddings, n, d), usedRuntime: 'wasm_fallback' };
}

export async function handleMlWorkerMessage(
  msg: MlWorkerRequest,
): Promise<MlWorkerResponse> {
  try {
    if (msg.type === 'classify_runtime') {
      const runtime = await classifyComputeRuntime();
      return {
        id: msg.id,
        ok: true,
        type: 'runtime_classified',
        runtime,
        provenance: runtimeToProvenance(runtime),
      };
    }

    if (msg.type === 'redact_pii') {
      const summary = await redactPiiClientSide(msg.text, { useRampart: msg.useRampart });
      return { id: msg.id, ok: true, type: 'pii_redacted', summary };
    }

    if (msg.type === 'compute_cosine') {
      const runtime = await classifyComputeRuntime();
      const { matrix, usedRuntime } = await computeCosineBestAvailable(
        msg.embeddings,
        msg.n,
        msg.d,
        runtime,
      );
      return {
        id: msg.id,
        ok: true,
        type: 'cosine_ready',
        cosineMatrix: matrix,
        n: msg.n,
        runtime: usedRuntime,
        provenance: runtimeToProvenance(usedRuntime),
      };
    }

    if (msg.type === 'embed_and_cosine') {
      const modelId = msg.modelId ?? DEFAULT_EMBEDDING_MODEL;
      const runtime = await classifyComputeRuntime();
      const preferredDevice = runtime === 'webgpu' ? 'webgpu' : 'wasm';
      const { fn, device } = await getEmbeddingPipeline(modelId, preferredDevice);
      const output = await fn(msg.texts, { pooling: 'mean', normalize: true });
      const n = msg.texts.length;
      const d = output.dims[1] ?? Math.floor(output.data.length / Math.max(1, n));
      const emb = new Float32Array(output.data);
      const activeRuntime: ComputeRuntimeKind =
        device === 'webgpu' ? 'webgpu' : runtime === 'software_webgpu' ? 'software_webgpu' : 'wasm_fallback';
      const { matrix, usedRuntime } = await computeCosineBestAvailable(emb, n, d, activeRuntime);

      return {
        id: msg.id,
        ok: true,
        type: 'embeddings_ready',
        embeddings: emb,
        cosineMatrix: matrix,
        n,
        d,
        runtime: usedRuntime,
        provenance: runtimeToProvenance(usedRuntime),
        modelId,
      };
    }

    return { id: (msg as { id: string }).id, ok: false, error: 'Unsupported worker message type' };
  } catch (err) {
    return {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'ML worker error',
    };
  }
}

// Attach message handler when executing inside a Web Worker global scope.
if (typeof self !== 'undefined' && typeof (self as { postMessage?: unknown }).postMessage === 'function') {
  self.addEventListener('message', (event: MessageEvent<MlWorkerRequest>) => {
    void handleMlWorkerMessage(event.data).then((response) => {
      self.postMessage(response);
    });
  });
}
