// CausalFork — Row-major N x N cosine similarity matrix compute shader
// Input embeddings: N rows x D float32 values (D = 384, N <= 150)
// Output matrix: N x N float32 values in [-1.0, 1.0] (diagonal 1.0 for non-zero vectors)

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
