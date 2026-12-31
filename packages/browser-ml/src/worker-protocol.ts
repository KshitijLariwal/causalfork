import type { ComputeRuntimeKind } from './cosine.ts';
import type { RedactionSummary } from './pii-redactor.ts';

export type ProvenanceBadge =
  | 'Precomputed Baseline'
  | 'WebGPU Live'
  | 'WASM Fallback';

export type MlWorkerRequest =
  | {
      id: string;
      type: 'classify_runtime';
    }
  | {
      id: string;
      type: 'embed_and_cosine';
      texts: string[];
      /** Compact 384-dim quantized default model (never 304 MB EmbeddingGemma). */
      modelId?: string;
    }
  | {
      id: string;
      type: 'compute_cosine';
      embeddings: Float32Array;
      n: number;
      d: number;
    }
  | {
      id: string;
      type: 'redact_pii';
      text: string;
      useRampart?: boolean;
    };

export type MlWorkerResponse =
  | {
      id: string;
      ok: true;
      type: 'runtime_classified';
      runtime: ComputeRuntimeKind;
      provenance: ProvenanceBadge;
    }
  | {
      id: string;
      ok: true;
      type: 'embeddings_ready';
      embeddings: Float32Array;
      cosineMatrix: Float32Array;
      n: number;
      d: number;
      runtime: ComputeRuntimeKind;
      provenance: ProvenanceBadge;
      modelId: string;
    }
  | {
      id: string;
      ok: true;
      type: 'cosine_ready';
      cosineMatrix: Float32Array;
      n: number;
      runtime: ComputeRuntimeKind;
      provenance: ProvenanceBadge;
    }
  | {
      id: string;
      ok: true;
      type: 'pii_redacted';
      summary: RedactionSummary;
    }
  | {
      id: string;
      ok: false;
      error: string;
    };
