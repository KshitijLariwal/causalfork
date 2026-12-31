export {
  classifyComputeRuntime,
  computeCosineMatrixCpu,
  computeCosineMatrixWebGpu,
  COSINE_SIMILARITY_WGSL,
} from './cosine.ts';
export type {
  ComputeRuntimeKind,
  CosineAdapterLike,
  GpuNavigatorLike,
  MinimalGpuDevice,
} from './cosine.ts';

export {
  loadOptionalRampartAdapter,
  redactPiiClientSide,
  redactPiiDeterministic,
} from './pii-redactor.ts';
export type { RampartRedactorAdapter, RedactionSummary } from './pii-redactor.ts';

export { DEFAULT_EMBEDDING_MODEL, handleMlWorkerMessage } from './ml-worker.ts';
export type {
  MlWorkerRequest,
  MlWorkerResponse,
  ProvenanceBadge,
} from './worker-protocol.ts';
