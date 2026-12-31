export interface ApiHealthResponse {
  ok: boolean;
  mode?: string;
  env?: string;
  bindings?: Record<string, boolean>;
  timestamp?: string;
}

export interface QuotaProviderUsage {
  providerKey: string;
  windowDate: string;
  resetTimezone: string;
  requestsUsed: number;
  tokensOrNeuronsUsed: number;
}

export interface ApiQuotaSnapshot {
  generatedAt: string;
  heliumCap: number;
  heliumUsed: number;
  heliumRemaining: number;
  heliumWindowDate: string;
  workersAiNeuronsCap: number;
  workersAiNeuronsUsed: number;
  workersAiNeuronsRemaining: number;
  workersAiWindowDate: string;
  providers: QuotaProviderUsage[];
}

export interface AuditLogRow {
  audit_id: string;
  session_id: string;
  branch_id: string;
  step_idx: number;
  principal: string;
  action: string;
  resource: string;
  decision: 'permit' | 'forbid';
  reason_policy_ids: string[];
  input_sha256: string;
  decided_at: string;
}

export interface PendingHitlServerRecord {
  branchId: string;
  workflowId: string;
  stepIdx: number;
  proposedArgsJson: string;
  proposedArgsSha256: string;
  status: string;
  createdAt: string;
}

export interface BranchOutcomeServerRecord {
  branchId: string;
  recoveryUplift: number;
  beforeScore: number;
  afterScore: number;
  provenance: string;
  model: string;
  completedAt: string;
}

export interface ServerSessionSnapshot {
  sessionId: string | null;
  source: string | null;
  title: string | null;
  branches: Array<{
    branchId: string;
    sessionId: string;
    parentBranchId: string | null;
    forkStepIdx: number;
    intervention: string;
    pitrBookmark: string | null;
    status: string;
    workflowInstanceId?: string | null;
    createdAt: string;
    updatedAt: string;
  }>;
  steps: Array<{
    stepIdx: number;
    branchId: string;
    agentId: string;
    agentRole: string;
    kind: 'thought' | 'tool_call' | 'tool_result' | 'message' | 'error';
    content: string;
    toolName?: string;
    toolGroup?: 'readonly' | 'mutating';
  }>;
  edges: Array<{
    edgeId: string;
    branchId: string;
    sourceStepIdx: number;
    targetStepIdx: number;
    relation: 'temporal' | 'data_dependency' | 'tool_effect' | 'causal_blame';
    weight?: number;
  }>;
  manifestPins: Array<{ toolName: string; manifestSha256: string; firstSeenStepIdx: number; pinnedAt: string }>;
  analysisJson?: string | null;
  branchOutcomes?: BranchOutcomeServerRecord[];
  pendingHitl?: PendingHitlServerRecord[];
  auditLog?: AuditLogRow[];
}

export interface ByokKeys {
  geminiKey?: string;
  openRouterKey?: string;
}

function buildByokHeaders(byok?: ByokKeys): Record<string, string> {
  const headers: Record<string, string> = {};
  if (byok?.geminiKey?.trim()) {
    headers['X-BYOK-Gemini-Key'] = byok.geminiKey.trim();
  }
  if (byok?.openRouterKey?.trim()) {
    headers['X-BYOK-OpenRouter-Key'] = byok.openRouterKey.trim();
  }
  return headers;
}

export async function checkApiHealth(): Promise<ApiHealthResponse> {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (!res.ok) return { ok: false, mode: `http_${res.status}` };
    const data = (await res.json()) as ApiHealthResponse;
    return data;
  } catch {
    return { ok: false, mode: 'unreachable' };
  }
}

export async function fetchQuota(): Promise<ApiQuotaSnapshot | null> {
  const res = await fetch('/api/quota', { cache: 'no-store' });
  if (!res.ok) return null;
  return (await res.json()) as ApiQuotaSnapshot;
}

export async function bootstrapSession(payload: {
  sessionId: string;
  source: string;
  title: string;
  steps: Array<{
    stepIdx: number;
    agentId: string;
    agentRole: string;
    kind: 'thought' | 'tool_call' | 'tool_result' | 'message' | 'error';
    content: string;
    toolName?: string;
    toolGroup?: 'readonly' | 'mutating';
  }>;
}): Promise<{ ok: boolean; sessionId: string; snapshot: ServerSessionSnapshot; auditLog: AuditLogRow[] }> {
  const res = await fetch('/api/sessions/bootstrap', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Session bootstrap failed (${res.status})`);
  }
  return (await res.json()) as {
    ok: boolean;
    sessionId: string;
    snapshot: ServerSessionSnapshot;
    auditLog: AuditLogRow[];
  };
}

export async function fetchSession(sessionId: string): Promise<ServerSessionSnapshot> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to fetch session ${sessionId} (${res.status})`);
  }
  return (await res.json()) as ServerSessionSnapshot;
}

export async function analyzeSession(
  sessionId: string,
  byok?: ByokKeys,
): Promise<Record<string, unknown>> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/analyze`, {
    method: 'POST',
    headers: { ...buildByokHeaders(byok) },
  });
  if (!res.ok) {
    throw new Error(`Live analysis failed (${res.status})`);
  }
  return (await res.json()) as Record<string, unknown>;
}

export async function triggerDrill(
  sessionId: string,
  drill: 'schema_drift' | 'deadbugz_rugpull' | 'hitl_pause',
  stepIdx?: number,
): Promise<Record<string, unknown>> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/drill`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ drill, ...(stepIdx !== undefined ? { stepIdx } : {}) }),
  });
  if (!res.ok) {
    throw new Error(`Drill ${drill} failed (${res.status})`);
  }
  return (await res.json()) as Record<string, unknown>;
}

export async function forkSession(
  sessionId: string,
  body: {
    forkStepIdx: number;
    intervention: string;
    deterministicOnly?: boolean;
  },
  byok?: ByokKeys,
): Promise<{ ok: boolean; workflowInstanceId: string; branch: { branchId: string; status: string } }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...buildByokHeaders(byok) },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Fork failed (${res.status})`);
  }
  return (await res.json()) as {
    ok: boolean;
    workflowInstanceId: string;
    branch: { branchId: string; status: string };
  };
}

export async function submitHitlApproval(
  sessionId: string,
  body: {
    workflowInstanceId: string;
    branchId: string;
    stepIdx: number;
    approverId: string;
    approved: boolean;
    proposedArgsSha256: string;
    rationale: string;
  },
): Promise<{ ok: boolean; approved: boolean }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/hitl`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`HITL approval failed (${res.status})`);
  }
  return (await res.json()) as { ok: boolean; approved: boolean };
}

export async function escalateSession(
  sessionId: string,
  byok?: ByokKeys,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/escalate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...buildByokHeaders(byok) },
    body: JSON.stringify({}),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, body };
}

export interface SessionWsHandlers {
  onStatus: (status: 'connected' | 'disconnected' | 'hibernated') => void;
  onEvent: (event: Record<string, unknown>) => void;
}

export function connectSessionWebSocket(
  sessionId: string,
  handlers: SessionWsHandlers,
): () => void {
  let closedManually = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: number | null = null;

  const openSocket = () => {
    if (closedManually) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/api/sessions/${encodeURIComponent(sessionId)}/ws`;
    try {
      ws = new WebSocket(url);
    } catch {
      handlers.onStatus('disconnected');
      return;
    }

    ws.addEventListener('open', () => {
      handlers.onStatus('connected');
      try {
        ws?.send('ping');
      } catch {
        // Ignore transient close.
      }
    });

    ws.addEventListener('message', (evt) => {
      if (evt.data === 'pong') {
        handlers.onStatus('connected');
        return;
      }
      if (typeof evt.data === 'string') {
        try {
          const parsed = JSON.parse(evt.data) as Record<string, unknown>;
          handlers.onEvent(parsed);
        } catch {
          // Ignore malformed frames.
        }
      }
    });

    ws.addEventListener('close', () => {
      handlers.onStatus('hibernated');
      if (!closedManually) {
        reconnectTimer = window.setTimeout(openSocket, 2500);
      }
    });

    ws.addEventListener('error', () => {
      handlers.onStatus('disconnected');
    });
  };

  openSocket();

  return () => {
    closedManually = true;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
    }
    try {
      ws?.close();
    } catch {
      // Already closed.
    }
  };
}
