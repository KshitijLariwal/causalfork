export type ComputeRuntimeKind = 'webgpu' | 'software_webgpu' | 'wasm_fallback';

export interface CosineAdapterLike {
  info?: {
    vendor?: string;
    architecture?: string;
    device?: string;
    description?: string;
  };
  isFallbackAdapter?: boolean;
}

export interface GpuNavigatorLike {
  gpu?: {
    requestAdapter: () => Promise<CosineAdapterLike | null>;
  };
}

const SOFTWARE_ADAPTER_RE = /(swiftshader|llvmpipe|software|warp|lavapipe)/i;

/**
 * Classifies the active browser compute backend honestly, flagging software
 * adapters (SwiftShader / llvmpipe) as "software_webgpu" rather than claiming
 * live hardware WebGPU.
 */
export async function classifyComputeRuntime(
  nav: GpuNavigatorLike | undefined = typeof navigator !== 'undefined'
    ? (navigator as unknown as GpuNavigatorLike)
    : undefined,
): Promise<ComputeRuntimeKind> {
  if (!nav?.gpu || typeof nav.gpu.requestAdapter !== 'function') {
    return 'wasm_fallback';
  }
  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) {
      return 'wasm_fallback';
    }
    if (adapter.isFallbackAdapter) {
      return 'software_webgpu';
    }
    const desc = [
      adapter.info?.vendor ?? '',
      adapter.info?.architecture ?? '',
      adapter.info?.device ?? '',
      adapter.info?.description ?? '',
    ].join(' ');
    if (SOFTWARE_ADAPTER_RE.test(desc)) {
      return 'software_webgpu';
    }
    return 'webgpu';
  } catch {
    return 'wasm_fallback';
  }
}

/**
 * Deterministic CPU/WASM reference implementation of row-major N x N cosine similarity.
 * Handles zero vectors safely (returns 0 instead of NaN).
 */
export function computeCosineMatrixCpu(
  embeddings: Float32Array,
  n: number,
  d: number,
): Float32Array {
  if (n < 0 || d < 0) {
    throw new RangeError('Dimensions n and d must be non-negative');
  }
  if (embeddings.length < n * d) {
    throw new RangeError(`Expected at least ${n * d} floats, received ${embeddings.length}`);
  }

  const out = new Float32Array(n * n);
  const norms = new Float64Array(n);

  for (let i = 0; i < n; i += 1) {
    const off = i * d;
    let sumSq = 0;
    for (let k = 0; k < d; k += 1) {
      const v = embeddings[off + k]!;
      sumSq += v * v;
    }
    norms[i] = Math.sqrt(sumSq);
  }

  for (let i = 0; i < n; i += 1) {
    const normI = norms[i]!;
    out[i * n + i] = normI > 1e-12 ? 1.0 : 0.0;
    for (let j = i + 1; j < n; j += 1) {
      const normJ = norms[j]!;
      let score = 0;
      if (normI > 1e-12 && normJ > 1e-12) {
        let dot = 0;
        const offI = i * d;
        const offJ = j * d;
        for (let k = 0; k < d; k += 1) {
          dot += embeddings[offI + k]! * embeddings[offJ + k]!;
        }
        score = Math.min(1, Math.max(-1, dot / (normI * normJ)));
      }
      out[i * n + j] = score;
      out[j * n + i] = score;
    }
  }

  return out;
}

// Inline shader source reference matches src/shaders/cosine-similarity.wgsl so
// callers in browser bundles and workers can compile without filesystem access.
export const COSINE_SIMILARITY_WGSL = `
struct Params {
  n: u32,
  d: u32,
  _pad0: u32,
  _pad1: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> embeddings: array<f32>;
@group(0) @binding(2) var<storage, read_write> similarity: array<f32>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let row = gid.x;
  let col = gid.y;
  let n = params.n;
  let d = params.d;

  if (row >= n || col >= n) {
    return;
  }

  let rowOffset = row * d;
  let colOffset = col * d;

  var dot: f32 = 0.0;
  var normA: f32 = 0.0;
  var normB: f32 = 0.0;

  for (var k: u32 = 0u; k < d; k = k + 1u) {
    let a = embeddings[rowOffset + k];
    let b = embeddings[colOffset + k];
    dot = dot + a * b;
    normA = normA + a * a;
    normB = normB + b * b;
  }

  let denom = sqrt(normA) * sqrt(normB);
  var score: f32 = 0.0;
  if (denom > 1e-12) {
    score = clamp(dot / denom, -1.0, 1.0);
  }

  similarity[row * n + col] = score;
}
`;

export interface MinimalGpuDevice {
  createShaderModule: (descriptor: { code: string }) => unknown;
  createBuffer: (descriptor: { size: number; usage: number }) => {
    getMappedRange: () => ArrayBuffer;
    mapAsync: (mode: number) => Promise<void>;
    unmap: () => void;
    destroy: () => void;
  };
  createComputePipeline: (descriptor: {
    layout: 'auto';
    compute: { module: unknown; entryPoint: string };
  }) => {
    getBindGroupLayout: (index: number) => unknown;
  };
  createBindGroup: (descriptor: {
    layout: unknown;
    entries: Array<{ binding: number; resource: { buffer: unknown } }>;
  }) => unknown;
  createCommandEncoder: () => {
    beginComputePass: () => {
      setPipeline: (pipeline: unknown) => void;
      setBindGroup: (index: number, bindGroup: unknown) => void;
      dispatchWorkgroups: (x: number, y: number, z?: number) => void;
      end: () => void;
    };
    copyBufferToBuffer: (
      src: unknown,
      srcOffset: number,
      dst: unknown,
      dstOffset: number,
      size: number,
    ) => void;
    finish: () => unknown;
  };
  queue: {
    writeBuffer: (buffer: unknown, offset: number, data: ArrayBufferView | ArrayBuffer) => void;
    submit: (commands: unknown[]) => void;
  };
}

// WebGPU buffer usage & map mode bit flags (constants avoid requiring global GPUBufferUsage in Node/Workers).
const GPU_USAGE_MAP_READ = 0x0001;
const GPU_USAGE_COPY_SRC = 0x0004;
const GPU_USAGE_COPY_DST = 0x0008;
const GPU_USAGE_UNIFORM = 0x0040;
const GPU_USAGE_STORAGE = 0x0080;
const GPU_MAP_MODE_READ = 0x0001;

/**
 * Computes the N x N cosine-similarity matrix on a WebGPU GPUDevice using
 * cosine-similarity.wgsl. Callers should fall back to computeCosineMatrixCpu
 * if WebGPU is unavailable or throws at runtime.
 */
export async function computeCosineMatrixWebGpu(
  device: MinimalGpuDevice,
  embeddings: Float32Array,
  n: number,
  d: number,
): Promise<Float32Array> {
  if (n === 0) return new Float32Array(0);
  if (embeddings.length < n * d) {
    throw new RangeError(`Expected at least ${n * d} floats, received ${embeddings.length}`);
  }

  const outBytes = n * n * 4;
  const embBytes = n * d * 4;

  const paramsData = new Uint32Array([n, d, 0, 0]);
  const paramsBuf = device.createBuffer({
    size: paramsData.byteLength,
    usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
  });
  const embBuf = device.createBuffer({
    size: embBytes,
    usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
  });
  const simBuf = device.createBuffer({
    size: outBytes,
    usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_SRC,
  });
  const readBuf = device.createBuffer({
    size: outBytes,
    usage: GPU_USAGE_COPY_DST | GPU_USAGE_MAP_READ,
  });

  device.queue.writeBuffer(paramsBuf, 0, paramsData);
  device.queue.writeBuffer(embBuf, 0, embeddings.subarray(0, n * d));

  const shaderModule = device.createShaderModule({ code: COSINE_SIMILARITY_WGSL });
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: shaderModule, entryPoint: 'main' },
  });

  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paramsBuf } },
      { binding: 1, resource: { buffer: embBuf } },
      { binding: 2, resource: { buffer: simBuf } },
    ],
  });

  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  const wg = Math.ceil(n / 8);
  pass.dispatchWorkgroups(wg, wg, 1);
  pass.end();
  encoder.copyBufferToBuffer(simBuf, 0, readBuf, 0, outBytes);
  device.queue.submit([encoder.finish()]);

  await readBuf.mapAsync(GPU_MAP_MODE_READ);
  const mapped = readBuf.getMappedRange();
  const result = new Float32Array(mapped.slice(0));
  readBuf.unmap();

  paramsBuf.destroy();
  embBuf.destroy();
  simBuf.destroy();
  readBuf.destroy();

  return result;
}
